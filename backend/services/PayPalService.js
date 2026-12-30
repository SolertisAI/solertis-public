"use strict";

/**
 * @file PayPalService.js
 * @description Cliente de PayPal Orders API v2 (Checkout) + verificación de webhooks.
 *
 * Se comunica directamente con la API REST de PayPal usando `fetch` global
 * (Node 18+). El Client Secret vive SOLO en backend/.env y nunca sale del
 * servidor: el frontend únicamente recibe un `order.id` para renderizar los
 * botones de PayPal.
 */

const crypto = require("node:crypto");

// ── Entorno de PayPal (sandbox vs live) ──────────────────────────────────────
//
// Las credenciales determinan el entorno: un Client ID de sandbox SOLO
// autentica contra `api-m.sandbox.paypal.com` y uno de live SOLO contra
// `api-m.paypal.com`. `PAYPAL_ENV` es por tanto una pista, no la verdad.
//
// Antes el default era "live": si el hosting no definía `PAYPAL_ENV` (o lo
// definía como "live" con credenciales de sandbox), el backend llamaba a la API
// equivocada, PayPal respondía `invalid_client`, `createOrder` fallaba y el SDK
// cerraba la ventana de checkout al instante → el usuario veía
// "PayPal no está disponible en este momento" sin ninguna pista de la causa.
//
// Ahora, ante `invalid_client` (señal inequívoca de que las credenciales
// pertenecen al otro entorno), el servicio reintenta contra el entorno alterno
// y se queda con el que autentica, dejando constancia en el log y en /health.
// Un fallo de red NO provoca el cambio: solo `invalid_client` lo hace.
const API_BASES = Object.freeze({
  sandbox: "https://api-m.sandbox.paypal.com",
  live: "https://api-m.paypal.com",
});
const ENV_NAMES = Object.freeze(["sandbox", "live"]);

/**
 * Normaliza el valor de `PAYPAL_ENV`.
 * @param {unknown} value
 * @returns {"sandbox"|"live"|null} null si falta o no es un entorno válido
 */
function normalizeEnvName(value) {
  const name = String(value ?? "").trim().toLowerCase();
  return ENV_NAMES.includes(name) ? name : null;
}

// `PAYPAL_ENV` tal y como lo declaró el operador (null si falta o es inválido).
const DECLARED_ENV = normalizeEnvName(process.env.PAYPAL_ENV);

// Entorno realmente en uso; se resuelve en runtime y puede corregir a DECLARED_ENV.
let activeEnv = DECLARED_ENV;

// Nota de la corrección aplicada (null si `PAYPAL_ENV` era correcto o no existía).
let envOverrideNote = null;

// true cuando una autenticación real ya confirmó el entorno activo.
let envResolved = false;

// Montos de donación → insignia (autoritativo en el servidor: el cliente no
// puede reclamar una insignia de $300 habiendo pagado $20).
const DONATION_BADGES = Object.freeze({
  "20": "CONTRIBUIDOR",
  "50": "INVERSOR",
  "300": "DIGNATARIO",
});

// Token OAuth en caché (client_credentials).
let cachedToken = null;
let tokenExpiresAt = 0;

/**
 * CRC-32 (IEEE 802.3, reflejado, poly 0xEDB88320).
 * PayPal usa el CRC-32 decimal del body crudo para firmar los webhooks HS256.
 * @param {Buffer|string} buf
 * @returns {number} unsigned 32-bit integer
 */
function crc32(buf) {
  const table = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), "utf8");
  let crc = 0 ^ -1;
  for (let i = 0; i < bytes.length; i++) {
    crc = (crc >>> 8) ^ table[(crc ^ bytes[i]) & 0xff];
  }
  return (crc ^ -1) >>> 0;
}

class PayPalService {
  /**
   * Entorno declarado por el operador en `PAYPAL_ENV`.
   * @returns {"sandbox"|"live"|null}
   */
  getDeclaredEnv() {
    return DECLARED_ENV;
  }

  /**
   * Entorno realmente en uso ("sandbox" | "live").
   * @returns {"sandbox"|"live"}
   */
  getActiveEnv() {
    return activeEnv || "sandbox";
  }

  /**
   * Motivo por el que se ignoró `PAYPAL_ENV` (null si no hubo corrección).
   * @returns {string|null}
   */
  getEnvOverrideNote() {
    return envOverrideNote;
  }

  /**
   * Indica si una autenticación real ya confirmó el entorno activo. Mientras
   * sea false, `getActiveEnv()` solo refleja lo declarado en `PAYPAL_ENV`.
   * @returns {boolean}
   */
  isEnvResolved() {
    return envResolved;
  }

  /**
   * Resuelve el entorno y calienta el token OAuth al arrancar, para que
   * `/health` informe del entorno real (no del declarado) y la primera
   * donación no pague la latencia del OAuth. Nunca lanza: un fallo aquí solo
   * deja el aviso en el log.
   * @returns {Promise<void>}
   */
  async warmUp() {
    if (!this.isConfigured()) {
      console.warn("[PayPal] sin credenciales: el botón mostrará \"PayPal no está disponible\".");
      return;
    }

    try {
      await this.getAccessToken();
      const note = envOverrideNote ? ` — ${envOverrideNote}` : "";
      console.log(`[PayPal] entorno activo: ${this.getActiveEnv()}${note}`);
    } catch (err) {
      console.error(`[PayPal] no se pudo autenticar al arrancar: ${err.message}`);
    }
  }

  getApiBase() {
    return API_BASES[this.getActiveEnv()];
  }

  isConfigured() {
    return Boolean(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET);
  }

  /**
   * Solicita un token OAuth `client_credentials` contra un entorno concreto.
   * @param {"sandbox"|"live"} env
   * @returns {Promise<{ok: boolean, token?: string, expiresIn?: number, invalidClient: boolean, error?: string}>}
   */
  async requestToken(env) {
    const basic = Buffer.from(
      `${process.env.PAYPAL_CLIENT_ID}:${process.env.PAYPAL_CLIENT_SECRET}`
    ).toString("base64");

    const res = await fetch(`${API_BASES[env]}/v1/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(15_000),
    });

    const data = await res.json().catch(() => ({}));
    if (res.ok && data.access_token) {
      return {
        ok: true,
        token: data.access_token,
        expiresIn: data.expires_in,
        invalidClient: false,
      };
    }

    return {
      ok: false,
      invalidClient: data.error === "invalid_client",
      error: data.error_description || data.error || String(res.status),
    };
  }

  async getAccessToken() {
    if (cachedToken && Date.now() < tokenExpiresAt - 60_000) {
      return cachedToken;
    }

    if (!this.isConfigured()) {
      throw new Error("PayPal no está configurado (PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET)");
    }

    // Primero el entorno ya resuelto (o el declarado, o sandbox como default
    // seguro) y después el alterno, que solo se prueba ante `invalid_client`.
    const first = activeEnv || DECLARED_ENV || "sandbox";
    const attempts = [first, ...ENV_NAMES.filter((name) => name !== first)];

    let lastError = null;
    for (const env of attempts) {
      const result = await this.requestToken(env);

      if (result.ok) {
        if (DECLARED_ENV && env !== DECLARED_ENV) {
          envOverrideNote =
            `PAYPAL_ENV="${DECLARED_ENV}" no coincide con las credenciales; ` +
            `usando "${env}". Corrige PAYPAL_ENV en el hosting para evitar esta corrección.`;
          console.warn(`[PayPal] ${envOverrideNote}`);
        }
        activeEnv = env;
        envResolved = true;
        cachedToken = result.token;
        tokenExpiresAt = Date.now() + (result.expiresIn || 3600) * 1000;
        return cachedToken;
      }

      lastError = new Error(`Error de autenticación PayPal (${env}): ${result.error}`);

      // Cualquier fallo que no sea `invalid_client` (red, 5xx, rate limit) se
      // propaga: cambiar de entorno ahí enmascararía el problema real.
      if (!result.invalidClient) throw lastError;
    }

    throw lastError;
  }

  /**
   * Crea una orden de captura (intent=CAPTURE).
   * @param {number} amountUsd
   * @param {string} userId
   * @returns {Promise<{id: string, status: string, links: Array}>}
   */
  async createOrder(amountUsd, userId) {
    const token = await this.getAccessToken();
    const value = Number(amountUsd).toFixed(2);

    const res = await fetch(`${this.getApiBase()}/v2/checkout/orders`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [
          {
            custom_id: String(userId),
            amount: { currency_code: "USD", value },
          },
        ],
      }),
      signal: AbortSignal.timeout(15_000),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.id) {
      throw new Error(`Error al crear la orden PayPal: ${data.message || data.error || res.status}`);
    }
    return data;
  }

  /**
   * Captura una orden previamente aprobada por el comprador.
   * @param {string} orderId
   * @returns {Promise<object>} objeto de captura de PayPal
   */
  async captureOrder(orderId) {
    const token = await this.getAccessToken();
    const res = await fetch(`${this.getApiBase()}/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(15_000),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Error al capturar la orden PayPal: ${data.message || data.error || res.status}`);
    }
    return data;
  }

  /**
   * Extrae el monto realmente capturado (USD) del objeto de captura.
   * @param {object} captureData
   * @returns {number}
   */
  extractCapturedAmount(captureData) {
    const unit = captureData?.purchase_units?.[0] || {};
    const capture = unit?.payments?.captures?.[0] || {};
    const raw = capture?.amount?.value || unit?.amount?.value || "0";
    const value = Number(raw);
    return Number.isFinite(value) ? value : 0;
  }

  /**
   * Extrae el estado de la captura (e.g. "COMPLETED", "PENDING", "DECLINED").
   * @param {object} captureData
   * @returns {string}
   */
  extractCaptureStatus(captureData) {
    const unit = captureData?.purchase_units?.[0] || {};
    const capture = unit?.payments?.captures?.[0] || {};
    return String(capture?.status || captureData?.status || "").toUpperCase();
  }

  /**
   * Extrae el código de moneda de la captura (e.g. "USD").
   * @param {object} captureData
   * @returns {string}
   */
  extractCapturedCurrency(captureData) {
    const unit = captureData?.purchase_units?.[0] || {};
    const capture = unit?.payments?.captures?.[0] || {};
    return String(capture?.amount?.currency_code || unit?.amount?.currency_code || "").toUpperCase();
  }

  /**
   * Extrae el `custom_id` (userId) asociado a la orden/captura.
   * @param {object} captureData
   * @returns {string|null}
   */
  extractCustomId(captureData) {
    const unit = captureData?.purchase_units?.[0] || {};
    const capture = unit?.payments?.captures?.[0] || {};
    return capture?.custom_id || unit?.custom_id || null;
  }

  /**
   * Extrae el id de la orden padre desde el objeto de captura (para el webhook).
   * @param {object} captureData
   * @returns {string|null}
   */
  extractOrderId(captureData) {
    const related = captureData?.purchase_units?.[0]?.payments?.captures?.[0]
      ?.supplementary_data?.related_ids?.order_id;
    return related || captureData?.id || null;
  }

  /**
   * Extrae el id de la captura individual desde la respuesta de PayPal.
   * @param {object} captureData
   * @returns {string|null}
   */
  extractCaptureId(captureData) {
    return captureData?.purchase_units?.[0]?.payments?.captures?.[0]?.id || captureData?.id || null;
  }

  /**
   * Insignia asociada a un monto de donación (o null si no corresponde).
   * @param {number} amount
   * @returns {string|null}
   */
  badgeForAmount(amount) {
    const key = String(amount);
    return DONATION_BADGES[key] || null;
  }

  /**
   * Verifica la firma de un webhook de PayPal (fail-closed).
   *
   * - En `NODE_ENV === 'production'`: SIEMPRE rechaza `HS256`.
   * - Cuando `this.getActiveEnv() === 'live'` o existe `PAYPAL_WEBHOOK_ID` (para firmas no-HS256),
   *   verifica exclusivamente vía API oficial `POST /v1/notifications/verify-webhook-signature`.
   * - En entornos no productivos (`!production`), conserva `_verifyHs256` cuando `authAlgo === 'HS256'`
   *   y `PAYPAL_WEBHOOK_SECRET` está configurado (compatibilidad de tests).
   *
   * @param {object} headers - headers HTTP de la petición
   * @param {string|Buffer} rawBody - cuerpo crudo (sin parsear)
   * @returns {Promise<boolean>}
   */
  async verifyWebhook(headers = {}, rawBody) {
    const rawAlgo = String(headers["paypal-auth-algo"] || "").trim();
    const algo = rawAlgo.toUpperCase();
    const isProd = process.env.NODE_ENV === "production";
    const resolvedEnv = this.getActiveEnv();
    const webhookId = process.env.PAYPAL_WEBHOOK_ID || this.webhookId;
    const webhookSecret = process.env.PAYPAL_WEBHOOK_SECRET;

    if (!algo) {
      return false;
    }

    // En producción SIEMPRE se rechaza HS256 (solo verificación oficial PayPal).
    if (algo === "HS256") {
      if (isProd || !webhookSecret) {
        return false;
      }
      return this._verifyHs256(headers, rawBody);
    }

    if (algo !== "SHA256WITHRSA") {
      return false;
    }

    const transmissionId = headers["paypal-transmission-id"];
    const transmissionTime = headers["paypal-transmission-time"];
    const certUrl = headers["paypal-cert-url"];
    const transmissionSig = headers["paypal-transmission-sig"];

    if (!transmissionId || !transmissionTime || !certUrl || !transmissionSig) {
      return false;
    }

    if (!this._isTimestampFresh(transmissionTime)) {
      return false;
    }

    // SSRF guard: solo HTTPS y dominios oficiales de PayPal.
    if (!this._isOfficialPayPalCertUrl(certUrl)) {
      return false;
    }

    // En live/producción o cuando PAYPAL_WEBHOOK_ID está configurado, exigir webhookId
    // y verificar exclusivamente vía /v1/notifications/verify-webhook-signature.
    if (isProd || resolvedEnv === "live" || Boolean(webhookId)) {
      if (!webhookId) {
        return false;
      }
      return this._verifyViaPayPalApi({
        authAlgo: rawAlgo,
        certUrl,
        transmissionId,
        transmissionSig,
        transmissionTime,
        webhookId,
        rawBody,
      });
    }

    // Fail-closed si no hay webhookId ni entorno verificable
    return false;
  }

  /**
   * Valida que `paypal-cert-url` apunte por HTTPS a un dominio oficial de PayPal.
   * @private
   */
  _isOfficialPayPalCertUrl(certUrl) {
    let parsedUrl;
    try {
      parsedUrl = new URL(certUrl);
    } catch (_err) {
      return false;
    }
    if (parsedUrl.protocol !== "https:") return false;

    const host = parsedUrl.hostname.toLowerCase();
    return (
      host === "paypal.com" ||
      host.endsWith(".paypal.com") ||
      host.endsWith(".paypalobjects.com")
    );
  }

  /**
   * Verifica la firma de un webhook llamando al endpoint oficial de PayPal
   * `POST /v1/notifications/verify-webhook-signature`.
   * @private
   */
  async _verifyViaPayPalApi({
    authAlgo,
    certUrl,
    transmissionId,
    transmissionSig,
    transmissionTime,
    webhookId,
    rawBody,
  }) {
    let webhookEvent;
    try {
      const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody);
      webhookEvent = JSON.parse(bodyStr);
    } catch (_err) {
      return false;
    }

    if (!webhookEvent || typeof webhookEvent !== "object") {
      return false;
    }

    try {
      const token = await this.getAccessToken();
      const res = await fetch(`${this.getApiBase()}/v1/notifications/verify-webhook-signature`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          auth_algo: authAlgo,
          cert_url: certUrl,
          transmission_id: transmissionId,
          transmission_sig: transmissionSig,
          transmission_time: transmissionTime,
          webhook_id: webhookId,
          webhook_event: webhookEvent,
        }),
        signal: AbortSignal.timeout(10_000),
      });

      if (!res.ok) return false;
      const data = await res.json().catch(() => null);
      return data?.verification_status === "SUCCESS";
    } catch (_err) {
      return false;
    }
  }

  /**
   * Valida que `paypal-transmission-time` sea una fecha ISO válida dentro de una
   * ventana razonable (±5 minutos) para mitigar replay attacks de webhooks viejos.
   * @private
   */
  _isTimestampFresh(timestamp, maxAgeMs = 5 * 60 * 1000) {
    if (!timestamp) return false;
    const tsMs = Date.parse(String(timestamp));
    if (!Number.isFinite(tsMs)) return false;
    return Math.abs(Date.now() - tsMs) <= maxAgeMs;
  }

  /**
   * Verificación HS256 (HMAC-SHA256 + CRC32 del body).
   * @private
   */
  _verifyHs256(headers, rawBody) {
    const webhookId = process.env.PAYPAL_WEBHOOK_ID;
    const webhookSecret = process.env.PAYPAL_WEBHOOK_SECRET;
    const transmissionId = headers["paypal-transmission-id"];
    const timestamp = headers["paypal-transmission-time"];
    const signature = headers["paypal-transmission-sig"];

    if (!webhookId || !webhookSecret || !transmissionId || !timestamp || !signature) {
      return false;
    }

    if (!this._isTimestampFresh(timestamp)) {
      return false;
    }

    const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody);
    const crc = crc32(Buffer.from(bodyStr, "utf8"));
    const signedPayload = `${transmissionId}|${timestamp}|${webhookId}|${crc}`;

    const expected = crypto
      .createHmac("sha256", webhookSecret)
      .update(signedPayload)
      .digest("base64");

    const a = Buffer.from(expected);
    const b = Buffer.from(signature);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  /**
   * Verificación SHA256withRSA: valida la firma contra el certificado público
   * de PayPal publicado en `paypal-cert-url`.
   * PayPal firma `${transmissionId}|${timestamp}|${webhookId}|${crc32(rawBody)}`.
   * @private
   */
  async _verifyRsa(headers, rawBody) {
    const webhookId = process.env.PAYPAL_WEBHOOK_ID;
    const transmissionId = headers["paypal-transmission-id"];
    const timestamp = headers["paypal-transmission-time"];
    const certUrl = headers["paypal-cert-url"];
    const signature = headers["paypal-transmission-sig"];
    if (!webhookId || !transmissionId || !timestamp || !certUrl || !signature) return false;

    if (!this._isTimestampFresh(timestamp)) return false;

    // SSRF guard: solo HTTPS y dominios oficiales de PayPal.
    let parsedUrl;
    try {
      parsedUrl = new URL(certUrl);
    } catch (_err) {
      return false;
    }
    if (parsedUrl.protocol !== "https:") return false;

    const host = parsedUrl.hostname.toLowerCase();
    const isPayPalHost =
      host === "paypal.com" ||
      host.endsWith(".paypal.com") ||
      host.endsWith(".paypalobjects.com");
    if (!isPayPalHost) return false;

    try {
      const res = await fetch(certUrl, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return false;
      const pem = await res.text();
      const cert = new crypto.X509Certificate(pem);

      // Verificar vigencia del certificado X.509
      const now = Date.now();
      const validFrom = Date.parse(cert.validFrom);
      const validTo = Date.parse(cert.validTo);
      if (Number.isFinite(validFrom) && now < validFrom) return false;
      if (Number.isFinite(validTo) && now > validTo) return false;

      const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), "utf8");
      const crc = crc32(bodyBuf);
      const signedPayload = Buffer.from(`${transmissionId}|${timestamp}|${webhookId}|${crc}`, "utf8");
      const sigBuf = Buffer.from(signature, "base64");
      return crypto.verify("sha256", signedPayload, cert.publicKey, sigBuf);
    } catch (_err) {
      return false;
    }
  }
}

const paypalService = new PayPalService();
paypalService.PayPalService = PayPalService;

module.exports = paypalService;
