"use strict";

/**
 * @file services/user/AvatarService.js
 * @description Servicio de validación, sanitización y subida segura de avatares (CU21 — Refactor CU21.md §3–§5).
 *
 * Implementa el patrón GoF **Chain of Responsibility (`IAvatarValidationHandler`)**:
 *   1. `FileSizeGuard`: rechaza buffers vacíos o que superen el límite de 2 MB.
 *   2. `MagicBytesGuard`: verifica firmas binarias reales (JPEG `FF D8 FF`, PNG `89 50 4E 47 0D 0A 1A 0A`,
 *      WebP `RIFF....WEBP`) rechazando MIME types falsificados, SVG, HTML o ejecutables.
 *   3. `ImageSanitizer`: elimina segmentos de metadatos EXIF/comentarios (JPEG APP1..APP15/COM,
 *      PNG tEXt/zTXt/iTXt/eXIf), sanitiza el nombre/path del objeto y fuerza el `contentType`
 *      derivado exclusivamente de los magic bytes verificados.
 */

const supabase = require("../../lib/supabase");

const BUCKET = "avatars";
const MAX_SIZE = 2 * 1024 * 1024; // 2 MB
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const AVATAR_FOLDER = "avatars";

/**
 * Contrato base Chain of Responsibility (`<<interface>> IAvatarValidationHandler`).
 */
class IAvatarValidationHandler {
  constructor() {
    this.nextHandler = null;
  }

  /**
   * @param {IAvatarValidationHandler} handler
   * @returns {IAvatarValidationHandler}
   */
  setNext(handler) {
    this.nextHandler = handler;
    return handler;
  }

  /**
   * @param {object} fileContext
   * @returns {Promise<object>}
   */
  async handle(fileContext) {
    if (this.nextHandler) {
      return this.nextHandler.handle(fileContext);
    }
    return fileContext;
  }
}

/**
 * Guarda 1: Valida presencia y límite de tamaño del archivo (default 2 MB).
 */
class FileSizeGuard extends IAvatarValidationHandler {
  constructor(maxBytes = MAX_SIZE) {
    super();
    this.maxBytes = maxBytes;
  }

  async handle(fileContext) {
    const buffer = fileContext?.buffer;
    const limit = fileContext?.maxBytes || this.maxBytes;

    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      const err = new Error("El archivo de avatar está vacío o es inválido.");
      err.statusCode = 400;
      err.code = "INVALID_AVATAR";
      throw err;
    }

    if (buffer.length > limit) {
      const limitMb = Math.round((limit / (1024 * 1024)) * 100) / 100;
      const err = new Error(`El archivo excede el límite permitido de ${limitMb}MB.`);
      err.statusCode = 400;
      err.code = "AVATAR_TOO_LARGE";
      throw err;
    }

    return super.handle(fileContext);
  }
}

/**
 * Guarda 2: Verifica magic bytes reales del buffer (inmune a spoofing de Content-Type).
 */
class MagicBytesGuard extends IAvatarValidationHandler {
  /**
   * Detecta formato real a partir de la firma binaria inicial.
   * @param {Buffer} buffer
   * @returns {{ verifiedMime: string, ext: string } | null}
   */
  detectMagicBytes(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 3) {
      return null;
    }

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    ) {
      return { verifiedMime: "image/png", ext: "png" };
    }

    // JPEG: FF D8 FF
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return { verifiedMime: "image/jpeg", ext: "jpg" };
    }

    // WebP: RIFF....WEBP
    if (
      buffer.length >= 12 &&
      buffer.slice(0, 4).toString("ascii") === "RIFF" &&
      buffer.slice(8, 12).toString("ascii") === "WEBP"
    ) {
      return { verifiedMime: "image/webp", ext: "webp" };
    }

    return null;
  }

  async handle(fileContext) {
    const detected = this.detectMagicBytes(fileContext.buffer);

    if (!detected) {
      const err = new Error(
        "Firma binaria inválida. Solo se permiten imágenes reales JPEG, PNG o WebP."
      );
      err.statusCode = 400;
      err.code = "INVALID_MAGIC_BYTES";
      throw err;
    }

    fileContext.verifiedMime = detected.verifiedMime;
    fileContext.ext = detected.ext;

    return super.handle(fileContext);
  }
}

/**
 * Guarda 3: Elimina metadatos EXIF/texto embebidos y sanitiza nombre y Content-Type.
 */
class ImageSanitizer extends IAvatarValidationHandler {
  /**
   * Elimina segmentos de metadatos EXIF/ICC/COM de un JPEG (APP1..APP15, COM)
   * conservando SOI, APP0 (JFIF), tablas de cuantización/Huffman y payload de imagen.
   * Si el buffer es un fixture mínimo sin estructura completa de segmentos, lo conserva intacto.
   * @param {Buffer} buffer
   * @returns {Buffer}
   */
  _stripJpegMetadata(buffer) {
    if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
      return buffer;
    }

    const chunks = [buffer.slice(0, 2)]; // SOI
    let offset = 2;

    while (offset + 1 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        // Resto del stream (o buffer mínimo de test)
        chunks.push(buffer.slice(offset));
        return Buffer.concat(chunks);
      }

      const marker = buffer[offset + 1];

      // Start of Scan (SOS = 0xDA) o End of Image (EOI = 0xD9): copiar el resto tal cual
      if (marker === 0xda || marker === 0xd9) {
        chunks.push(buffer.slice(offset));
        return Buffer.concat(chunks);
      }

      // Marcadores sin longitud (RST0..RST7, TEM)
      if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        chunks.push(buffer.slice(offset, offset + 2));
        offset += 2;
        continue;
      }

      if (offset + 4 > buffer.length) {
        chunks.push(buffer.slice(offset));
        return Buffer.concat(chunks);
      }

      const segmentLength = buffer.readUInt16BE(offset + 2);
      const segmentEnd = offset + 2 + segmentLength;

      if (segmentLength < 2 || segmentEnd > buffer.length) {
        // Estructura truncada/mínima: no corromper el buffer
        return buffer;
      }

      // Descartar APP1..APP15 (0xE1..0xEF, incluye EXIF/XMP/ICC) y COM (0xFE)
      const isMetadataSegment = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
      if (!isMetadataSegment) {
        chunks.push(buffer.slice(offset, segmentEnd));
      }

      offset = segmentEnd;
    }

    return Buffer.concat(chunks);
  }

  /**
   * Elimina chunks textuales/EXIF de un PNG (`tEXt`, `zTXt`, `iTXt`, `eXIf`).
   * Si el buffer es un fixture mínimo sin chunks completos, lo conserva intacto.
   * @param {Buffer} buffer
   * @returns {Buffer}
   */
  _stripPngMetadata(buffer) {
    if (buffer.length <= 8) return buffer;

    const strippedTypes = new Set(["tEXt", "zTXt", "iTXt", "eXIf"]);
    const chunks = [buffer.slice(0, 8)]; // Firma PNG
    let offset = 8;

    while (offset + 12 <= buffer.length) {
      const length = buffer.readUInt32BE(offset);
      const type = buffer.slice(offset + 4, offset + 8).toString("ascii");
      const totalChunkLength = 12 + length;

      if (offset + totalChunkLength > buffer.length) {
        // Fixture mínimo o truncado: retornar original sin corromper
        return buffer;
      }

      if (!strippedTypes.has(type)) {
        chunks.push(buffer.slice(offset, offset + totalChunkLength));
      }

      offset += totalChunkLength;
      if (type === "IEND") break;
    }

    return Buffer.concat(chunks);
  }

  /**
   * Sanitiza el userId para evitar path traversal en Storage.
   * @param {string} userId
   * @returns {string}
   */
  _sanitizePathSegment(userId) {
    const cleaned = String(userId || "unknown").replace(/[^a-zA-Z0-9_-]/g, "");
    return cleaned || "unknown";
  }

  async handle(fileContext) {
    let sanitizedBuffer = fileContext.buffer;

    if (fileContext.verifiedMime === "image/jpeg") {
      sanitizedBuffer = this._stripJpegMetadata(fileContext.buffer);
    } else if (fileContext.verifiedMime === "image/png") {
      sanitizedBuffer = this._stripPngMetadata(fileContext.buffer);
    }

    const safeUserId = this._sanitizePathSegment(fileContext.userId);
    const ext = fileContext.ext || "png";

    fileContext.sanitizedBuffer = sanitizedBuffer;
    fileContext.sanitizedContentType = fileContext.verifiedMime;
    fileContext.sanitizedFilename = `avatar.${ext}`;
    fileContext.storagePath = `${AVATAR_FOLDER}/${safeUserId}/avatar.${ext}`;

    return super.handle(fileContext);
  }
}

/**
 * Construye la cadena por defecto: FileSizeGuard -> MagicBytesGuard -> ImageSanitizer.
 */
function buildAvatarValidationChain(maxBytes = MAX_SIZE) {
  const sizeGuard = new FileSizeGuard(maxBytes);
  const magicGuard = new MagicBytesGuard();
  const sanitizer = new ImageSanitizer();
  sizeGuard.setNext(magicGuard).setNext(sanitizer);
  return sizeGuard;
}

class AvatarService {
  /**
   * @param {object} [deps]
   * @param {object} [deps.supabaseClient]
   * @param {IAvatarValidationHandler} [deps.validationChain]
   */
  constructor(deps = {}) {
    this.supabase = deps.supabaseClient || supabase;
    this.validationChain = deps.validationChain || buildAvatarValidationChain(MAX_SIZE);
  }

  /**
   * Ejecuta la cadena completa de validación y sanitización (Chain of Responsibility).
   * @param {Buffer} buffer
   * @param {string} [mimeType]
   * @param {string} [userId]
   * @returns {Promise<{ sanitizedBuffer: Buffer, verifiedMime: string, sanitizedContentType: string, ext: string, sanitizedFilename: string, storagePath: string }>}
   */
  async validateAndSanitize(buffer, mimeType = "", userId = "user") {
    const context = {
      buffer,
      mimeType,
      userId,
      maxBytes: MAX_SIZE,
    };
    return this.validationChain.handle(context);
  }

  /**
   * Validación síncrona retrocompatible (incluye verificación real de magic bytes).
   * @param {Buffer} buffer
   * @param {string} mimeType
   * @returns {{ valid: boolean; error?: string; code?: string; verifiedMime?: string }}
   */
  validate(buffer, mimeType) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      return { valid: false, code: "INVALID_AVATAR", error: "Archivo vacío o inválido." };
    }
    if (buffer.length > MAX_SIZE) {
      return {
        valid: false,
        code: "AVATAR_TOO_LARGE",
        error: `El archivo excede el límite de ${MAX_SIZE / 1024 / 1024}MB.`,
      };
    }
    const guard = new MagicBytesGuard();
    const detected = guard.detectMagicBytes(buffer);
    if (!detected) {
      return {
        valid: false,
        code: "INVALID_MAGIC_BYTES",
        error: `Firma binaria no permitida. Usa imágenes reales: ${ALLOWED_TYPES.join(", ")}`,
      };
    }
    if (mimeType && !ALLOWED_TYPES.includes(mimeType)) {
      return {
        valid: false,
        code: "INVALID_AVATAR",
        error: `Tipo de archivo no permitido. Usa: ${ALLOWED_TYPES.join(", ")}`,
      };
    }
    return { valid: true, verifiedMime: detected.verifiedMime };
  }

  /**
   * Valida, sanitiza y sube el avatar a Supabase Storage, reemplazando el anterior.
   * @param {string} userId
   * @param {Buffer} buffer
   * @param {string} mimeType
   * @returns {Promise<{ url: string; path: string; verifiedMime: string }>}
   */
  async procesarYSubirAvatar(userId, buffer, mimeType) {
    const result = await this.validateAndSanitize(buffer, mimeType, userId);
    const path = result.storagePath;

    // 1. Eliminar avatar anterior si existe
    await this.eliminarAvatarUsuario(userId);

    // 2. Subir buffer sanitizado con contentType verificado por magic bytes
    const { error: uploadError } = await this.supabase.storage
      .from(BUCKET)
      .upload(path, result.sanitizedBuffer, {
        contentType: result.sanitizedContentType,
        upsert: true,
      });

    if (uploadError) {
      const err = new Error(`Error al subir avatar: ${uploadError.message}`);
      err.statusCode = 500;
      err.code = "AVATAR_UPLOAD_FAILED";
      throw err;
    }

    // 3. Obtener URL pública con cache-busting
    const { data: urlData } = this.supabase.storage
      .from(BUCKET)
      .getPublicUrl(path);

    const publicUrl = `${urlData.publicUrl}?t=${Date.now()}`;

    return { url: publicUrl, path, verifiedMime: result.verifiedMime };
  }

  /**
   * Alias retrocompatible de `procesarYSubirAvatar`.
   */
  async upload(userId, buffer, mimeType) {
    return this.procesarYSubirAvatar(userId, buffer, mimeType);
  }

  /**
   * Elimina los objetos de avatar del usuario en Supabase Storage (best-effort seguro).
   * @param {string} userId
   * @returns {Promise<{ cleared: boolean, removedPaths: string[] }>}
   */
  async eliminarAvatarUsuario(userId) {
    if (!this.supabase || !this.supabase.storage) {
      return { cleared: false, removedPaths: [] };
    }

    const safeUserId = String(userId || "").replace(/[^a-zA-Z0-9_-]/g, "");
    if (!safeUserId) return { cleared: false, removedPaths: [] };

    const folder = `${AVATAR_FOLDER}/${safeUserId}`;
    const { data: files, error: listErr } = await this.supabase.storage
      .from(BUCKET)
      .list(folder);

    if (listErr) {
      throw new Error(`Error listando avatares en Storage: ${listErr.message}`);
    }

    if (Array.isArray(files) && files.length > 0) {
      const paths = files.map((f) => `${folder}/${f.name}`);
      const { error: removeErr } = await this.supabase.storage
        .from(BUCKET)
        .remove(paths);

      if (removeErr) {
        throw new Error(`Error eliminando avatares en Storage: ${removeErr.message}`);
      }
      return { cleared: true, removedPaths: paths };
    }

    return { cleared: true, removedPaths: [] };
  }

  /**
   * Alias retrocompatible de `eliminarAvatarUsuario`.
   */
  async remove(userId) {
    await this.eliminarAvatarUsuario(userId);
  }
}

const avatarService = new AvatarService();
avatarService.AvatarService = AvatarService;
avatarService.IAvatarValidationHandler = IAvatarValidationHandler;
avatarService.FileSizeGuard = FileSizeGuard;
avatarService.MagicBytesGuard = MagicBytesGuard;
avatarService.ImageSanitizer = ImageSanitizer;
avatarService.buildAvatarValidationChain = buildAvatarValidationChain;
avatarService.MAX_SIZE = MAX_SIZE;
avatarService.ALLOWED_TYPES = ALLOWED_TYPES;

module.exports = avatarService;
