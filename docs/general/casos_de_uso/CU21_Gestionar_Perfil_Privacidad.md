relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_05_Usuario_General](CU_Actor_05_Usuario_General.md)
- [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md)
- [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md)
- [Deudas_Tecnicas](../Deudas_Tecnicas.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)

# Arquitectura y Diseño CU21: Gestionar Perfil, Avatar y Privacidad GDPR

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 21**, aplicando el patrón GRASP de **Fabricación Pura**, la arquitectura **BCE (Boundary-Control-Entity)** y los **Patrones de Diseño GoF (Gamma et al.)**, alineada con el desacoplamiento de roles a navegabilidad pura (`[D_CU](../D_CU.md)`) y el modelo de base de datos (`[D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md)`):
- **`<<boundary>>`**: Pantalla de perfil/privacidad (`ProfilePrivacyUI`), persistencia relacional (`Database`), identidad externa (`SupabaseAuthBoundary`) y almacenamiento de objetos (`SupabaseStorageBoundary`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_GestionarPerfilYPrivacidadGDPR`) actuando como **Facade**, middleware de autenticación pura JWT (`AuthMiddleware`), cadena de validación de avatares (**Chain of Responsibility**), operaciones GDPR (**Template Method** + **Command**), decorador de auditoría (**Decorator**), repositorios (`UserRepository`, `ApiKeyRepository`) y servicio de auditoría (`AuditLogService`).
- **`<<interface>>`**: Contratos `IAvatarValidationHandler` e `IGdprOperation`.
- **`<<entity>>`**: Entidades del dominio (`User`, `ConsumerApiKey`, `EscrowHold`, `Transaction`, `AuditLog`).

---

## 1. Ficha Funcional

| Campo | Especificación |
| :--- | :--- |
| **Identificador** | `CU21` |
| **Nombre** | Gestionar Perfil, Avatar y Privacidad GDPR |
| **Objetivo** | Permitir a un usuario autenticado gestionar su sesión por cookie `HttpOnly` (`solertis_session`), actualizar su perfil público sin comprometer la integridad del correo, subir o eliminar su avatar con validación binaria (*magic bytes* + sanitización EXIF), exportar sus datos personales (Portabilidad GDPR) y ejecutar el Derecho al Olvido completo de forma atómica y auditable. |
| **Actores Iniciadores** | - **Usuario Autenticado** (`[CU_Actor_05_Usuario_General](CU_Actor_05_Usuario_General.md)`) desde `ProfilePrivacyUI`. |
| **Actores Secundarios** | - **Supabase Auth (`SupabaseAuthBoundary`)**: verificación de JWT y eliminación definitiva de identidad en Derecho al Olvido.<br>- **Supabase Storage (`SupabaseStorageBoundary`)**: almacenamiento y purga de avatares sanitizados.<br>- **Supabase PostgreSQL** (`users`, `consumer_api_keys`, `escrow_holds`, `transactions`, `audit_logs`). |
| **Precondiciones** | 1. Sesión JWT válida verificada vía cookie `solertis_session` (`HttpOnly`) o cabecera `Authorization: Bearer <JWT>`.<br>2. Para subida de avatar: archivo binario `<= 2 MB` con firma real JPEG, PNG o WebP.<br>3. Para Derecho al Olvido: el usuario no debe tener retenciones activas en `escrow_holds` (`activeEscrowCount === 0`). |

### Flujo Principal
1. **Sincronización de Cookie de Sesión (`DT10`) y purga de almacenamiento cliente (`D04`)**: `ProfilePrivacyUI` invoca `POST /api/auth/session` (o `DELETE /api/auth/session` al cerrar sesión) para emitir/limpiar la cookie `solertis_session` (`HttpOnly; Secure; SameSite=Lax; Domain=.solertis.dev`). En el frontend, `AuthContext.tsx` (`purgeClientStorageOnSignOut`) barre automáticamente todas las claves `solertis.create_*` y `solertis_consumer_*` de `localStorage` y `sessionStorage` al ejecutar `signOut()` y en `onAuthStateChange` ante `SIGNED_OUT`, pérdida de sesión o cambio de usuario autenticado.
2. **Actualización Segura de Perfil**: `control_GestionarPerfilYPrivacidadGDPR.actualizarPerfilSeguro()` descarta mutaciones directas de `email` y excluye `avatar_url` de `ALLOWED_PROFILE_FIELDS` en `PATCH /api/auth/me` (solo gestionable mediante `POST`/`DELETE /api/auth/me/avatar` tras pasar la cadena de validación de `AvatarService`), valida `website` vía `validateSafeWebsiteUrl()` (`http:`/`https:` case-insensitive, máx. 2048 chars, sin `username`/`password`, normalización `""`/whitespace → `null` y rechazo `400 INVALID_WEBSITE_URL`), valida `preferred_role` como preferencia cosmética (`consumidor | contribuidor | tecnico`), persiste vía `UserRepository.updateProfileSafe()` y registra `USER_PROFILE_UPDATED` en `audit_logs`.
3. **Subida de Avatar Validada**: `services/user/AvatarService.js` ejecuta la cadena `FileSizeGuard` → `MagicBytesGuard` → `ImageSanitizer` (elimina EXIF y re-codifica), purga avatares previos en `SupabaseStorageBoundary`, sube el nuevo objeto, actualiza `users.avatar_url` y audita `USER_AVATAR_UPDATED`. *(Nota: la fachada raíz legacy `services/AvatarService.js`, `AuthService.js` y `UserService.js` fueron retiradas en L2.)*
4. **Exportación y Derecho al Olvido GDPR**: `AuditedPrivacyOperationDecorator` envuelve `ExportUserDataOperation` (recopila perfil, claves y retenciones) o `DeleteAccountGdprCommand`: verifica `EscrowHold` activos, asienta cierre contable en `Transaction` si `credits > 0`, revoca todas las `ConsumerApiKey`, purga avatares en Storage, anonimiza `User` atómicamente (`avatar_url = null`, `anonymized_at = now()`), elimina la cuenta en `SupabaseAuthBoundary` y registra `USER_DATA_ANONYMIZED` en `audit_logs`.

### Flujos Alternativos y Errores

| Código HTTP | Condición | Comportamiento |
| :--- | :--- | :--- |
| **`400 Bad Request`** | Sintaxis JWT inválida en `POST /api/auth/session`, avatar supera 2 MB, falla firma binaria (*magic bytes*) o estructura de imagen truncada PNG/JPEG/WebP (`INVALID_IMAGE_STRUCTURE`), `website` inválido (`INVALID_WEBSITE_URL`) o campos de perfil inválidos (`INVALID_AVATAR`). | `IAvatarValidationHandler` / controlador rechaza la solicitud antes de tocar Storage o BD. |
| **`401 Unauthorized`** | Cookie `solertis_session` o token Bearer ausente, inválido o expirado; o `supabase.auth.getUser(accessToken)` falla en `POST /api/auth/session` (`INVALID_SESSION_TOKEN`). | `authorize()` (`middleware/authorize.js`) / `SessionCookieController` deniega el acceso. |
| **`403 Forbidden`** | Mutación autenticada por cookie sin `Origin`/`Referer` permitido (`CSRF_ORIGIN_DENIED`). | `csrfOriginGuard` bloquea la petición cross-origin antes de alcanzar el controlador (`D05`). |
| **`409 Conflict`** | El usuario solicita Derecho al Olvido teniendo retenciones activas en `escrow_holds` (`ACTIVE_ESCROW_HOLDS_EXIST`). | `DeleteAccountGdprCommand` bloquea el borrado y registra `GDPR_ERASURE_BLOCKED_ESCROW` en `audit_logs`. |
| **`429 Too Many Requests`** | Superación de `authRateLimiter` (100 req / 15 min por IP con prefijo `"auth"`). | `rateLimiter` responde `429` sin afectar cuotas de otros planos (chat, ingesta, catálogo). |

### Postcondiciones y Reglas de Negocio
- **Inmutabilidad Self-Service de `email`**: El correo solo se modifica a través de flujos verificados de Supabase Auth; `preferred_role` es únicamente preferencia visual de UX.
- **Defensa XSS en Perfil y Frontend**: `avatar_url` está excluido de `ALLOWED_PROFILE_FIELDS` en `PATCH /api/auth/me` (solo modificable vía `POST`/`DELETE /api/auth/me/avatar` tras la cadena de `AvatarService`), y `website` exige `validateSafeWebsiteUrl()` (`http:`/`https:` case-insensitive, máx. 2048 chars, sin `username`/`password`, `""`/whitespace → `null`). En el frontend, `ContactChipsList.tsx` aplica `getSafeHttpUrl`, oculta valores `website` inválidos legados, resguarda `email`, aplica `encodeURIComponent` en `socials.*` y añade `rel="noopener noreferrer"`; `early-adopter/page.tsx` reemplaza ambos `dangerouslySetInnerHTML` por `renderTextWithStrong`.
- **Cierre Contable y Revocación Integral**: Ninguna cuenta anonimizada conserva JWT vivo en Supabase Auth, API keys activas (`consumer_api_keys`) ni archivos huérfanos en Storage.
- **Auditoría Inmutable**: Toda operación de perfil, avatar o GDPR genera traza *append-only* en `public.audit_logs`.
- **Validación de Sesión, CSRF Origin Guard y Estructura de Imágenes (Fase 3, `D05`/`D08`, 2026-12-30):**
  - `POST /api/auth/session` valida sintaxis JWT (`400`) y autenticidad vía `supabase.auth.getUser(accessToken)` (`401 INVALID_SESSION_TOKEN`), y acota `Max-Age` de la cookie `solertis_session` al rango **`[60s, 86400s]`**.
  - `csrfOriginGuard` protege mutaciones autenticadas por cookie devolviendo **`403 CSRF_ORIGIN_DENIED`** ante orígenes no permitidos (eximiendo peticiones explícitas con `Authorization: Bearer` / `X-API-Key` y `/api/paypal/webhook`).
  - `AvatarService` valida la integridad estructural de PNG (límites `IHDR`/`IEND`), JPEG (`SOI`/`EOI`) y WebP (`RIFF...WEBP`), rechazando archivos truncados con **`400 INVALID_IMAGE_STRUCTURE`**.
- **Purga automática de almacenamiento cliente (Fase 1, `D04`)**: `AuthContext.tsx` (`purgeClientStorageOnSignOut`) elimina todas las claves `solertis.create_*` y `solertis_consumer_*` tanto de `localStorage` como de `sessionStorage` en `signOut()` y en `onAuthStateChange` ante `SIGNED_OUT`, pérdida de sesión o cambio de usuario autenticado.
- **Protección de contraseñas en registro (mitigación [DT29](../Deudas_Tecnicas.md))**: `AuthPage.tsx` y `frontend/src/lib/passwordSecurity.ts` aplican en registro (`!isLogin`, sin bloquear logins existentes) política mínima de `>= 8` caracteres con al menos 1 letra y 1 dígito, más verificación **k-anonymity SHA-1** en cliente contra HaveIBeenPwned Pwned Passwords API v3 (`https://api.pwnedpasswords.com/range/<prefix5>`, cabecera `Add-Padding: true`, fail-open con timeout `2.5s`, mensaje localizado en `es`, `en`, `pt`, `zh` y `connect-src` en `frontend/next.config.ts`). El *enforcement* server-side en GoTrue (`auth_leaked_password_protection`) queda agendado en `DT29` por límite del plan Supabase Free hasta migrar a **Supabase Pro** (`DT21`).
- **Endpoint Ligero de Perfil y Micro-caché JWT `<= 30s` con Revocación Inmediata (Fase 4 Final, `D17`/`D21`, 2026-12-30):**
  - **`GET /api/users/:username/rags` (`D17`):** nuevo endpoint ligero y *privacy-safe* (`UserController.getUserRags` → `RagNodeRepository.findByCreatorId`, proyectando solo `RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS` + `RagSanitizer`): retorna **únicamente RAGs públicos** a visitantes anónimos o terceros, e incluye RAGs privados sanitizados **solo** cuando `viewerUserId === profileUser.id`. Consumido por `frontend/src/app/profile/[username]/page.tsx` vía `userService.getUserRags(username)`, eliminando la carga completa de `/api/rags/dashboard`.
  - **Micro-caché JWT `<= 30s` (`D21`):** implementado en `backend/lib/authHelpers.js` (`BoundedLruMap`, `maxSize: 2000`, `JWT_AUTH_CACHE_TTL_MS`, tope `30s`) y cableado en `middleware/authorize.js` y `lib/securityHelpers.js` (`getVerifiedUserWithCache`). Exige claim `exp` numérico futuro (`min(configuredTtlMs, expMs - now)`) y mantiene índice secundario `userId -> Set<tokenHash>` (`userTokensIndex` + índice inverso `tokenUserIndex` con limpieza en evicción LRU): revocación inmediata por token en `DELETE /api/auth/session` (`invalidateJwtToken(extractJwtToken(req))` en `backend/index.js`) y revocación inmediata multi-token por usuario en `DeleteAccountGdprCommand` (`invalidateJwtUser(userId)`). **`AdminAuthProxy` queda estrictamente excluido** (siempre GoTrue + `aal2` en vivo).

---

## 2. Contrato de Interfaz (API / Trigger)

| Endpoint | Auth & Rate Limit | Entrada Clave | Respuestas HTTP Esperadas |
| :--- | :--- | :--- | :--- |
| **`POST /api/auth/session`** / **`DELETE /api/auth/session`** | `authRateLimiter` (100 req / 15 min) · `csrfOriginGuard` | `{ access_token, expires_in }` (en `POST`; `Max-Age` acotado `[60s, 86400s]`) | `200 OK` (set/clear cookie `HttpOnly` `solertis_session`) · `400` (sintaxis JWT) · `401 INVALID_SESSION_TOKEN` · `403 CSRF_ORIGIN_DENIED` |
| **`PATCH /api/auth/me`** | JWT (`solertis_session` / Bearer) · `authRateLimiter` | `{ headline, bio, skills, website, preferred_role, contributor_mode }` (excluye `email` y `avatar_url`) | `200 OK` `{ data: updatedProfileDTO }` · `400 INVALID_WEBSITE_URL` · `401` |
| **`POST /api/auth/me/avatar`** / **`DELETE /api/auth/me/avatar`** | JWT · `authRateLimiter` | `multipart/form-data` (`file <= 2 MB` JPEG/PNG/WebP) | `200 OK` `{ data: { avatarUrl } }` · `400 INVALID_AVATAR` · `401` |
| **`GET /api/users/me/reporting`** / **`PATCH /api/users/me/reporting`** | JWT · `authRateLimiter` | Preferencias de reporte del usuario autenticado | `200 OK` · `401` |
| **`GET /api/users/:username`** | Público (solo lectura) | Perfil público por username | `200 OK` · `404` |
| **`GET /api/users/:username/rags`** | Público / Sesión opcional (`viewerUserId`) | RAGs del perfil (`RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS` + `RagSanitizer`); privados sanitizados solo si `viewerUserId === profileUser.id` (`D17`) | `200 OK` `{ data[] }` · `404` |
| **`GET /api/users/me/export`** | JWT · `authRateLimiter` | Sin body | `200 OK` (paquete JSON portátil GDPR) · `401` |
| **`DELETE /api/users/me`** | JWT · `authRateLimiter` | `{ confirmToken }` | `200 OK` `{ receipt: gdprReceipt }` · `401` · `409 ACTIVE_ESCROW_HOLDS_EXIST` |

---

## 3. Arquitectura, Diagnóstico y Patrones GoF

### 3.1 Diagnóstico: Problemas de Mantenibilidad, Performance y Seguridad

La auditoría del código real en `prototipo/backend` (`auth.routes.js`, `user.routes.js`, `AuthController.js`, `UserController.js`, `AuthService.js`, `UserService.js`, `AvatarService.js`, `UserRepository.js`, `AuditLogService.js`) reveló las siguientes brechas críticas:

| Severidad | Categoría | Ubicación (`archivo:línea`) | Diagnóstico del Problema Actual |
| :--- | :--- | :--- | :--- |
| **CRÍTICA** | Seguridad / Cumplimiento GDPR | `services/UserService.js:121-149` | **Derecho al Olvido incompleto**: `anonymizeUserData()` solo sobreescribe campos en `public.users`. **No elimina al usuario en Supabase Auth (GoTrue)** (`auth.admin.deleteUser` ausente), dejando el JWT y credenciales vivas; **no revoca las `consumer_api_keys`** activas (siguen operativas en `/v1` y `/mcp/rags`); pone `credits: 0` (`L144`) **sin verificar `escrow_holds` activos ni registrar asiento de cierre en `transactions`**; **deja `avatar_url` huérfana** en `users` (omite `avatar_url: null` y silencia fallos de Storage con `console.warn` en `L126`), y omite limpiar `contributor_mode`, `pronouns` y `skills`. |
| **CRÍTICA** | Cumplimiento / Schema Drift (DT7) | `services/AuditLogService.js:46-52`, `controllers/UserController.js:28-33,49-54,71-76,108-113` | **Auditoría ausente en producción**: La tabla `audit_logs` no existe en LIVE (`Deudas_Tecnicas.md:82`). `AuditLogService.log()` captura el error con `console.error` (`L51`), perdiendo silenciosamente la prueba legal de consentimiento, exportación y anonimización GDPR. Además, `AuthController.updateMe`, `uploadAvatar` y `deleteAvatar` no invocan auditoría, y `UserController` repite `require("../services/AuditLogService")` dentro de cada método. |
| **ALTA** | Seguridad / Integridad de Identidad | `services/AuthService.js:49-53, 72-77` | **Edición de `email` sin sincronizar Auth y bypass de `UserRepository`**: `allowedFields` (`L50`) permite mutar `users.email` directamente vía `PATCH /api/auth/me` sin sincronizar con Supabase Auth ni verificar propiedad del correo (riesgo de desincronización de identidad y secuestro de `pending_badges`). Además, `AuthService.js:12-16, 72-77` y `auth.routes.js:49-62` acceden directo a `supabase.from("users")`, rompiendo el Repository Pattern declarado en `UserRepository.js:6-7`. |
| **ALTA** | Seguridad / Subida de Archivos | `services/AvatarService.js:23-37`, `routes/auth.routes.js:15-26`, `controllers/AuthController.js:59-62` | **Sin validación de *magic bytes* ni sanitización**: `AvatarService.validate()` y `multer.fileFilter` confían exclusivamente en el `mimetype` HTTP enviado por el cliente y el límite de 2 MB, sin inspeccionar firmas binarias reales (*magic bytes* JPEG/PNG/WebP) ni re-codificar/eliminar metadatos EXIF. Además, `uploadAvatar()` sube al bucket (`L59`) y actualiza `users.avatar_url` (`L62`) sin compensación si falla el `UPDATE`, dejando objetos huérfanos. |
| **MEDIA** | Mantenibilidad / Duplicación | `services/AuthService.js:26-34,84-90`, `services/UserService.js:64-71`, `routes/auth.routes.js:38-97` | **Duplicación `AuthService` vs `UserService`**: Ambos duplican el conteo paralelo de `rag_nodes` y `contributions` y el enriquecimiento de `badges`; `AuthService.js:14,27-28` emplea `select("*")` en vez de proyecciones explícitas (D6/P6). Asimismo, `POST /api/auth/profile` inline en `auth.routes.js:38-97` duplica la intención de `UserService.registerUser` (`UserService.js:21-47`) sin reclamar `pending_badges`. |
| **MEDIA** | Arquitectura / Performance | `services/AuthService.js:47-53`, `services/UserService.js:96-114`, `D_Entidad_Relacion.md:514` | **Semántica de `preferred_role` y búsqueda sin índice trigram**: Tras desacoplar roles a navegabilidad pura (`D_CU.md`), `users.preferred_role` es únicamente una **preferencia UX cosmética de vista inicial** (sin efecto en `authorize.js`). Por otro lado, `exportUserData()` omite metadatos de `consumer_api_keys` y `escrow_holds`, y la búsqueda de usuarios con `ILIKE '%query%'` carece de índice `GIN (username gin_trgm_ops)` (D5). |

---

### 3.2 Alcance de la Refactorización (AS-IS vs. TO-BE)

| Dimensión | Estado Actual (AS-IS — `CU21` previo y código heredado) | Arquitectura Objetivo (TO-BE — BCE + GoF en `casos_de_uso/CU21`) |
| :--- | :--- | :--- |
| **Modelo de Clases (§4)** | Solo 2 entidades anémicas con lógica acoplada (`User` con `updateProfile()`, `uploadAvatar()`, `anonymizeUserData()`, `exportUserData()` y `AuditLog.log()`). Sin boundaries, sin controlador de caso de uso ni interfaces. | Arquitectura **BCE** completa con fachada de fabricación pura `control_GestionarPerfilYPrivacidadGDPR`, boundaries explícitos (`Database`, `RedisCache`, `SupabaseAuthBoundary`, `SupabaseStorageBoundary`), repositorios (`UserRepository`, `ApiKeyRepository`) y entidades puras (`User`, `ConsumerApiKey`, `EscrowHold`, `Transaction`, `AuditLog`). |
| **Autenticación y `preferred_role`** | `authorize.js` consultaba `preferred_role` en BD; `AuthService.updateProfile` descartaba `preferred_role` por T9 pero permitía editar `email` sin validar. | **`AuthMiddleware.requireAuth(req)`** valida únicamente JWT vía `SupabaseAuthBoundary`. `email` se bloquea en actualización self-service; `preferred_role` se valida contra `['consumidor', 'contribuidor', 'tecnico']` como preferencia cosmética de vista inicial UX. |
| **Subida de Avatar** | Validación superficial de `mimetype` y tamaño en `AvatarService.validate()`. Sin sanitización EXIF ni rollback de objetos huérfanos. | **Chain of Responsibility (`IAvatarValidationHandler`)**: `FileSizeGuard` $\to$ `MagicBytesGuard` (verificación binaria real) $\to$ `ImageSanitizer` (strip EXIF/re-encode), seguido de subida a `SupabaseStorageBoundary` y persistencia vía `UserRepository` con limpieza compensatoria en fallo. |
| **Derecho al Olvido GDPR** | Actualización parcial de `users` con `credits: 0`, sin revocar API keys, sin chequear escrow, sin limpiar `avatar_url` y sin borrar en Supabase Auth. | **Template Method (`AbstractGdprOperation`) + Command (`DeleteAccountGdprCommand`) + Decorator (`AuditedPrivacyOperationDecorator`)**: verifica `EscrowHold` activos (bloquea `409` si hay retenciones), asienta cierre contable en `Transaction` si `credits > 0`, revoca `ConsumerApiKey` vía `ApiKeyRepository`, purga avatar en `SupabaseStorageBoundary`, anonimiza `User` (`avatar_url = null`, `anonymized_at = now()`), elimina identidad en `SupabaseAuthBoundary` y registra traza inmutable en `AuditLogService.logEvent(...)`. |
| **Auditoría y Persistencia** | `audit_logs` inexistente en LIVE (DT7); errores silenciados en consola; `AuthService` bypassa `UserRepository`. | Tabla `audit_logs` desplegada con RLS + trigger *append-only*, cobertura transversal vía `AuditedPrivacyOperationDecorator` y acceso a datos 100 % centralizado en `UserRepository` / `ApiKeyRepository` + índice `GIN (username gin_trgm_ops)`. |

---

### 3.3 Patrones de Diseño GoF (Gamma) Aplicados

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Facade** | Estructural | La gestión de perfil, avatar, preferencias de reporte y derechos GDPR está fragmentada entre `AuthController`, `UserController`, `AuthService`, `UserService`, `AvatarService` y handlers inline en `auth.routes.js`, duplicando lógica y bypassando `UserRepository`. | **`control_GestionarPerfilYPrivacidadGDPR`** actúa como fachada de fabricación pura que unifica los puntos de entrada del CU21, centraliza el estado de sesión en memoria y coordina repositorios, servicios de avatar y operaciones GDPR. |
| **Chain of Responsibility** | Comportamiento | `AvatarService.js:23-37` valida únicamente `mimetype` y tamaño en un bloque monolítico vulnerable a spoofing de `Content-Type` y archivos con metadatos EXIF o payloads embebidos. | **`IAvatarValidationHandler`** encadena **`FileSizeGuard`** (límite 2 MB) $\to$ **`MagicBytesGuard`** (firmas reales `FF D8 FF`, `89 50 4E 47`, `52 49 46 46...57 45 42 50`) $\to$ **`ImageSanitizer`** (re-codificación y eliminación EXIF) antes de tocar `SupabaseStorageBoundary`. |
| **Template Method** | Comportamiento | Las operaciones GDPR (exportación de acceso, anonimización/olvido) comparten pasos invariantes de verificación de existencia del usuario, ejecución protegida y emisión de recibo de cumplimiento, hoy dispersos en `UserService.js`. | **`AbstractGdprOperation`** implementa `IGdprOperation` y define el método plantilla `execute(userId, ctx)` (`validarPrecondiciones()` $\to$ `doExecute()` $\to$ `construirRecibo()`), especializado por **`ExportUserDataOperation`** y **`DeleteAccountGdprCommand`**. |
| **Command** | Comportamiento | `UserService.anonymizeUserData()` (`L121-149`) ejecuta un borrado incompleto e inconsistente que omite verificar `escrow_holds`, revocar `consumer_api_keys`, asentar `transactions`, nulificar `avatar_url` y eliminar la cuenta en Supabase Auth. | **`DeleteAccountGdprCommand`** encapsula el Derecho al Olvido como comando transaccional y auditable que orquesta: verificación de escrow activo, cierre de saldo en ledger, revocación masiva de API keys, limpieza de Storage, anonimización atómica en BD y eliminación en `SupabaseAuthBoundary`. |
| **Decorator** | Estructural | `UserController.js` repite llamadas manuales y `require()` dinámicos a `AuditLogService` en 4 métodos, mientras `AuthController` omite auditar cambios de perfil y avatar, generando huecos de cumplimiento normativo. | **`AuditedPrivacyOperationDecorator`** implementa `IGdprOperation`, envuelve cualquier operación de privacidad o comando GDPR y garantiza el registro automático e inmutable mediante `AuditLogService.logEvent(userId, action, resourceId, ipAddress, metadata)`. |

---

## 4. Diagrama de Clases

El diagrama modela la fachada **`control_GestionarPerfilYPrivacidadGDPR`**, la cadena de validación de avatares (**`IAvatarValidationHandler`**), la jerarquía de operaciones GDPR (**`IGdprOperation`** / **`AbstractGdprOperation`** / **`DeleteAccountGdprCommand`** / **`ExportUserDataOperation`**), el decorador de auditoría (**`AuditedPrivacyOperationDecorator`**), los repositorios compartidos (**`UserRepository`**, **`ApiKeyRepository`**), los boundaries (**`Database`**, **`SupabaseAuthBoundary`**, **`SupabaseStorageBoundary`**) y las entidades puras del dominio.

```mermaid
classDiagram
    %% ===== BOUNDARIES =====
    class ProfilePrivacyUI {
        <<boundary>>
        +solicitarActualizarPerfil(payload)
        +solicitarSubirAvatar(fileBuffer, mimeType)
        +solicitarDerechoAlOlvido(confirmToken)
        +mostrarResultado(response)
    }

    class Database {
        <<boundary>>
        +queryUserById(userId)
        +updateUserRow(userId, fields)
        +countActiveEscrowHolds(userId)
        +insertClosureTransaction(txData)
        +revokeConsumerApiKeys(userId)
        +executeAtomicGdprAnonymize(userId, anonymizedPayload)
        +insertAuditLog(auditData)
    }

    class SupabaseAuthBoundary {
        <<boundary>>
        +verifyJwt(token)
        +deleteAuthUser(userId)
    }

    class SupabaseStorageBoundary {
        <<boundary>>
        +uploadAvatarObject(path, sanitizedBuffer, contentType)
        +removeUserAvatars(userId)
        +getPublicUrl(path)
    }

    class RedisCache {
        <<boundary>>
        +incrementWindowAtomic(key, windowSec)
        +disconnect()
    }

    %% ===== CONTROLES COMPARTIDOS Y FACHADA DE FABRICACION PURA =====
    class AuthMiddleware {
        <<control>>
        +requireAuth(req)
        +optionalAuth(req)
    }

    class AuthCookieHelper {
        <<control>>
        +String SESSION_COOKIE_NAME
        +parseCookieHeader(cookieHeader)
        +cookieParserMiddleware(req, res, next)
        +extractSessionCookieToken(req)
        +extractJwtToken(req)
    }

    class SessionCookieController {
        <<control>>
        +establishSessionCookie(req, res)
        +clearSessionCookie(req, res)
        -buildSessionCookieString(tokenValue, maxAgeSeconds)
    }

    class control_GestionarPerfilYPrivacidadGDPR {
        <<control>>
        -UUID userId
        -String ipAddress
        -String currentAvatarUrl
        -Boolean hasActiveEscrow
        -String gdprAction
        +sincronizarPerfilInicial(userId, payload, ipAddress)
        +actualizarPerfilSeguro(userId, updates, ipAddress)
        +subirAvatarValidado(userId, fileBuffer, mimeType, ipAddress)
        +eliminarAvatar(userId, ipAddress)
        +ejecutarOperacionGdpr(userId, actionType, ipAddress)
    }

    class AuditLogService {
        <<control>>
        +logEvent(userId, action, resourceId, ipAddress, metadata)
    }

    class UserRepository {
        <<control>>
        +findById(userId)
        +findByUsername(username)
        +updateProfileSafe(userId, allowedFields)
        +anonymizeUserAtomic(userId, anonymizedPayload)
        +exportAllUserData(userId)
    }

    class ApiKeyRepository {
        <<control>>
        +revokeAllByUserId(userId)
        +findActiveByUserId(userId)
    }

    %% ===== CHAIN OF RESPONSIBILITY: VALIDACION Y SANITIZACION DE AVATAR =====
    class IAvatarValidationHandler {
        <<interface>>
        +setNext(handler)
        +handle(fileContext)
    }

    class FileSizeGuard {
        <<control>>
        -IAvatarValidationHandler nextHandler
        +setNext(handler)
        +handle(fileContext)
    }

    class MagicBytesGuard {
        <<control>>
        -IAvatarValidationHandler nextHandler
        +setNext(handler)
        +handle(fileContext)
    }

    class ImageSanitizer {
        <<control>>
        -IAvatarValidationHandler nextHandler
        +setNext(handler)
        +handle(fileContext)
    }

    class AvatarService {
        <<control>>
        -IAvatarValidationHandler validationChain
        +procesarYSubirAvatar(userId, fileBuffer, mimeType)
        +eliminarAvatarUsuario(userId)
    }

    %% ===== TEMPLATE METHOD + COMMAND + DECORATOR: PRIVACIDAD GDPR =====
    class IGdprOperation {
        <<interface>>
        +execute(userId, ctx)
    }

    class AbstractGdprOperation {
        <<control>>
        +execute(userId, ctx)
        #validarPrecondiciones(userId, ctx)
        #doExecute(userId, ctx)
        #construirRecibo(userId, result)
    }

    class ExportUserDataOperation {
        <<control>>
        +execute(userId, ctx)
        #validarPrecondiciones(userId, ctx)
        #doExecute(userId, ctx)
        #construirRecibo(userId, result)
    }

    class DeleteAccountGdprCommand {
        <<control>>
        +execute(userId, ctx)
        #validarPrecondiciones(userId, ctx)
        #doExecute(userId, ctx)
        #construirRecibo(userId, result)
    }

    class AuditedPrivacyOperationDecorator {
        <<control>>
        -IGdprOperation wrappedOperation
        +execute(userId, ctx)
    }

    %% ===== ENTIDADES =====
    class User {
        <<entity>>
        +UUID id
        +String username
        +String email
        +String headline
        +String bio
        +String[] skills
        +String avatar_url
        +String preferred_role
        +Numeric credits
        +Boolean privacy_consent
        +DateTime privacy_consent_date
        +Boolean contributor_mode
        +DateTime anonymized_at
        +new(data)
        +findById(userId)
        +updateProfile(userId, allowedFields)
        +anonymizeAtomic(userId, anonymizedPayload)
    }

    class ConsumerApiKey {
        <<entity>>
        +UUID id
        +UUID user_id
        +String rag_id
        +String api_key_hash
        +String name
        +String status
        +DateTime revoked_at
        +new(data)
        +revokeAllByUserId(userId)
    }

    class EscrowHold {
        <<entity>>
        +UUID id
        +UUID user_id
        +Integer amount_cents
        +String status
        +String idempotency_key
        +DateTime expires_at
        +new(data)
        +countActiveByUserId(userId)
    }

    class Transaction {
        <<entity>>
        +UUID id
        +UUID user_id
        +Numeric amount
        +Numeric balance_after
        +String type
        +UUID reference_id
        +String idempotency_key
        +DateTime created_at
        +new(data)
        +createClosure(txData)
    }

    class AuditLog {
        <<entity>>
        +UUID id
        +UUID user_id
        +String action
        +String resource_id
        +String ip_address
        +JSONB metadata
        +DateTime created_at
        +new(data)
        +create(auditData)
    }

    %% ===== RELACIONES DE ENTRADA Y FACHADA =====
    ProfilePrivacyUI ..> SessionCookieController : sincroniza_cookie_httponly
    ProfilePrivacyUI ..> AuthMiddleware : envia_cookie_solertis_session
    AuthMiddleware ..> RedisCache : aplica_authRateLimiter
    AuthMiddleware ..> AuthCookieHelper : extrae_jwt_prioritario_cookie
    AuthMiddleware ..> SupabaseAuthBoundary : verifica_token
    AuthMiddleware ..> control_GestionarPerfilYPrivacidadGDPR : delega_autenticado

    control_GestionarPerfilYPrivacidadGDPR ..> UserRepository : gestiona_perfil
    control_GestionarPerfilYPrivacidadGDPR ..> AvatarService : delega_avatar
    control_GestionarPerfilYPrivacidadGDPR ..> IGdprOperation : ejecuta_operacion_gdpr
    control_GestionarPerfilYPrivacidadGDPR ..> AuditLogService : audita_cambios_perfil

    %% ===== RELACIONES CHAIN OF RESPONSIBILITY (AVATAR) =====
    AvatarService o-- IAvatarValidationHandler : invoca_cadena
    IAvatarValidationHandler <|.. FileSizeGuard
    IAvatarValidationHandler <|.. MagicBytesGuard
    IAvatarValidationHandler <|.. ImageSanitizer
    FileSizeGuard o-- IAvatarValidationHandler : siguiente
    MagicBytesGuard o-- IAvatarValidationHandler : siguiente
    ImageSanitizer o-- IAvatarValidationHandler : siguiente
    AvatarService ..> SupabaseStorageBoundary : sube_y_elimina_objeto

    %% ===== RELACIONES TEMPLATE METHOD, COMMAND Y DECORATOR (GDPR) =====
    IGdprOperation <|.. AbstractGdprOperation
    IGdprOperation <|.. AuditedPrivacyOperationDecorator
    AuditedPrivacyOperationDecorator o-- IGdprOperation : envuelve
    AuditedPrivacyOperationDecorator ..> AuditLogService : registra_traza_gdpr
    AbstractGdprOperation <|-- ExportUserDataOperation
    AbstractGdprOperation <|-- DeleteAccountGdprCommand

    ExportUserDataOperation ..> UserRepository : exporta_datos
    ExportUserDataOperation ..> ApiKeyRepository : lista_metadatos_claves

    DeleteAccountGdprCommand ..> EscrowHold : valida_retenciones
    DeleteAccountGdprCommand ..> Transaction : registra_cierre
    DeleteAccountGdprCommand ..> ApiKeyRepository : revoca_claves
    DeleteAccountGdprCommand ..> AvatarService : purga_avatar
    DeleteAccountGdprCommand ..> UserRepository : anonimiza_usuario
    DeleteAccountGdprCommand ..> SupabaseAuthBoundary : elimina_identidad_auth

    %% ===== RELACIONES REPOSITORIOS, AUDITORIA, ENTIDADES Y BOUNDARY BD =====
    UserRepository ..> User : hidrata_y_actualiza
    ApiKeyRepository ..> ConsumerApiKey : revoca
    AuditLogService ..> AuditLog : crea_registro

    User ..> Database : persiste_usuario
    ConsumerApiKey ..> Database : actualiza_claves
    EscrowHold ..> Database : consulta_retenciones
    Transaction ..> Database : persiste_cierre_ledger
    AuditLog ..> Database : inserta_audit_log

    %% ===== RELACIONES ESTRUCTURALES ENTRE ENTIDADES =====
    User "1" -- "*" ConsumerApiKey : posee
    User "1" -- "*" EscrowHold : mantiene
    User "1" -- "*" Transaction : registra_en_ledger
    User "1" -- "*" AuditLog : genera_trazabilidad
```

### 4.1 Diagrama de Clases de Autenticación con Cookies `HttpOnly` (`DT10` — `solertis_session`)

El siguiente diagrama detalla la arquitectura de sesión basada en cookies `HttpOnly; Secure; SameSite=Lax; Domain=.solertis.dev` entre el frontend (`solertis.dev`) y el backend (`api.solertis.dev`), eliminando el almacenamiento persistente de `solertis.jwt` en `window.localStorage` y preservando compatibilidad con `Authorization: Bearer <token>` y llaves `sk-rag-...`:

```mermaid
classDiagram
    class AuthContextUI {
        <<boundary>>
        +syncAuthSession(accessToken, expiresIn)
        +clearAuthSession()
        +purgeClientStorageOnSignOut()
        +onAuthStateChange(event, session)
    }

    class AdminAuthGateUI {
        <<boundary>>
        +verifyMfaTotp(code)
        +syncAal2SessionCookie(accessToken, expiresIn)
    }

    class ApiClientBoundary {
        <<boundary>>
        +request(endpoint, optionsWithCredentialsInclude)
        +setJwt(inMemoryOnlyToken)
        +removeLegacyLocalStorageJwt()
    }

    class SessionCookieEndpoint {
        <<boundary>>
        +POST_api_auth_session(req, res)
        +DELETE_api_auth_session(req, res)
        -buildSessionCookieString(token, maxAge)
    }

    class AuthHelpers {
        <<control>>
        +String SESSION_COOKIE_NAME = "solertis_session"
        +parseCookieHeader(cookieHeader)
        +cookieParserMiddleware(req, res, next)
        +extractSessionCookieToken(req)
        +extractJwtToken(req)
    }

    class AuthorizeMiddleware {
        <<control>>
        +authorize()
        +optionalAuth(req, res, next)
    }

    class AdminAuthProxy {
        <<control>>
        +authenticate(req, res, next)
        -verifyAal2Claim(jwtToken)
    }

    class ControlConsultarChatRAG {
        <<control>>
        +resolveCaller(authContext)
    }

    class SupabaseAuthBoundary {
        <<boundary>>
        +getUser(jwtToken)
    }

    AuthContextUI ..> ApiClientBoundary : invoca_con_credentials_include
    AdminAuthGateUI ..> ApiClientBoundary : sincroniza_jwt_aal2_tras_mfa
    ApiClientBoundary ..> SessionCookieEndpoint : POST_y_DELETE_api_auth_session
    SessionCookieEndpoint ..> AuthHelpers : emite_cookie_HttpOnly_Secure_SameSiteLax
    AuthorizeMiddleware ..> AuthHelpers : extractJwtToken_prioriza_cookie
    AdminAuthProxy ..> AuthHelpers : extractJwtToken_prioriza_cookie
    ControlConsultarChatRAG ..> AuthHelpers : extractJwtToken_respetando_sk_rag
    AuthorizeMiddleware ..> SupabaseAuthBoundary : valida_jwt
    AdminAuthProxy ..> SupabaseAuthBoundary : valida_jwt_y_aal2
```

---

## 5. Diagrama de Secuencia

El diagrama detalla los tres flujos críticos del CU21 con entradas, salidas y manejo de errores explícitos:
1. **Actualización de perfil segura** (bloqueo de edición directa de `email`, `preferred_role` validado como preferencia UX cosmética y auditoría).
2. **Subida de avatar con *magic bytes* y sanitización** (**Chain of Responsibility** + rollback ante fallo de BD).
3. **Derecho al Olvido GDPR completo** (**Decorator** + **Template Method** + **Command**: verificación de `EscrowHold`, cierre contable en `Transaction`, revocación de `ConsumerApiKey`, purga en Storage, anonimización atómica en PostgreSQL, borrado en `SupabaseAuthBoundary` y registro en `AuditLogService`).

```mermaid
sequenceDiagram
    autonumber
    actor UI as "«boundary»<br/>ProfilePrivacyUI"
    participant MW as "«control»<br/>AuthMiddleware"
    participant SessCtrl as "«control»<br/>SessionCookieController"
    participant AuthB as "«boundary»<br/>SupabaseAuthBoundary"
    participant Redis as "«boundary»<br/>RedisCache"
    participant Ctrl as "«control»<br/>control_GestionarPerfilYPrivacidadGDPR"
    participant AvSvc as "«control»<br/>AvatarService"
    participant Chain as "«interface»<br/>IAvatarValidationHandler"
    participant Storage as "«boundary»<br/>SupabaseStorageBoundary"
    participant Dec as "«control»<br/>AuditedPrivacyOperationDecorator"
    participant Cmd as "«control»<br/>DeleteAccountGdprCommand"
    participant UserRepo as "«control»<br/>UserRepository"
    participant KeyRepo as "«control»<br/>ApiKeyRepository"
    participant Audit as "«control»<br/>AuditLogService"
    participant UserEnt as "«entity»<br/>User"
    participant KeyEnt as "«entity»<br/>ConsumerApiKey"
    participant EscrowEnt as "«entity»<br/>EscrowHold"
    participant TxEnt as "«entity»<br/>Transaction"
    participant AuditEnt as "«entity»<br/>AuditLog"
    participant DB as "«boundary»<br/>Database"

    %% ===== FLUJO 0: COOKIE DE SESION HTTPONLY (DT10) =====
    rect rgb(248, 248, 255)
        Note over UI,AuthB: Flujo 0 — Sincronización y Cierre de Cookie HttpOnly (POST / DELETE /api/auth/session)
        alt POST /api/auth/session (login / refresh)
            UI->>SessCtrl: establishSessionCookie({ access_token, expires_in })
            SessCtrl->>AuthB: verifyJwt(access_token)
            AuthB-->>SessCtrl: jwtClaims
            SessCtrl-->>UI: 200 OK + Set-Cookie: solertis_session (HttpOnly, Secure, SameSite=Lax)
        else DELETE /api/auth/session (logout)
            UI->>SessCtrl: clearSessionCookie()
            SessCtrl-->>UI: 200 OK + Set-Cookie: solertis_session= (Max-Age=0)
            Note over UI: Fase 1 (D04): AuthContext.tsx (purgeClientStorageOnSignOut) barre claves solertis.create_* y solertis_consumer_* en localStorage y sessionStorage (signOut, SIGNED_OUT, pérdida de sesión o cambio de usuario)
        end
    end

    %% ===== FLUJO 1: ACTUALIZACION DE PERFIL SEGURA =====
    rect rgb(245, 250, 245)
        Note over UI,DB: Flujo 1 — Actualización Segura de Perfil (email inmutable, preferred_role como preferencia UX)
        %% [OPT-FASE0-INGRESS]
        Note over MW,AuthB: Fase 0 — ipPreLimiter() (300 req/min por IP, memoria local) -> authRateLimiter (prefix "auth", 100 req / 15 min, clave ratelimit:auth:<ip>) -> requireAuth()
        UI->>MW: solicitarActualizarPerfil({ headline, bio, skills, preferred_role, email? })
        MW->>MW: requireAuth(req)
        MW->>AuthB: verifyJwt(bearerToken)
        AuthB-->>MW: jwtClaims { sub: userId }
        MW->>Ctrl: actualizarPerfilSeguro(userId, updates, ipAddress)
        Note right of Ctrl: Descarta "email" (solo vía Supabase Auth)<br/>Excluye "avatar_url" de ALLOWED_PROFILE_FIELDS<br/>Valida website con validateSafeWebsiteUrl()<br/>Valida preferred_role ∈ [consumidor, contribuidor, tecnico]
        Ctrl->>UserRepo: updateProfileSafe(userId, allowedFields)
        UserRepo->>UserEnt: updateProfile(userId, allowedFields)
        UserEnt->>DB: updateUserRow(userId, allowedFields)
        DB-->>UserEnt: updatedUserRow
        UserEnt->>UserEnt: new(updatedUserRow)
        UserEnt-->>UserRepo: UserEnt
        UserRepo-->>Ctrl: updatedProfileDTO
        Ctrl->>Audit: logEvent(userId, "USER_PROFILE_UPDATED", userId, ipAddress, { changedFields })
        Audit->>AuditEnt: create(auditData)
        AuditEnt->>DB: insertAuditLog(auditData)
        DB-->>AuditEnt: auditRow
        AuditEnt->>AuditEnt: new(auditRow)
        AuditEnt-->>Audit: auditId
        Ctrl-->>UI: mostrarResultado(200 OK { data: updatedProfileDTO })
    end

    %% ===== FLUJO 2: SUBIDA DE AVATAR CON CHAIN OF RESPONSIBILITY =====
    rect rgb(240, 248, 255)
        Note over UI,DB: Flujo 2 — Subida de Avatar (Chain of Responsibility: FileSizeGuard -> MagicBytesGuard -> ImageSanitizer)
        UI->>MW: solicitarSubirAvatar(fileBuffer, mimeType)
        MW->>MW: requireAuth(req)
        MW->>AuthB: verifyJwt(bearerToken)
        AuthB-->>MW: jwtClaims { sub: userId }
        MW->>Ctrl: subirAvatarValidado(userId, fileBuffer, mimeType, ipAddress)
        Ctrl->>AvSvc: procesarYSubirAvatar(userId, fileBuffer, mimeType)
        AvSvc->>Chain: handle({ buffer: fileBuffer, mimeType, maxBytes: 2097152 })
        Note right of Chain: 1) FileSizeGuard: buffer.length <= 2MB<br/>2) MagicBytesGuard: firma real JPEG/PNG/WebP<br/>3) ImageSanitizer: strip EXIF y re-encode
        alt Firma binaria (magic bytes) o tamaño inválido
            Chain-->>AvSvc: ValidationError("INVALID_MAGIC_BYTES")
            AvSvc-->>Ctrl: error 400 INVALID_AVATAR
            Ctrl-->>UI: mostrarResultado(400 Bad Request { code: "INVALID_AVATAR" })
        else Archivo verificado y sanitizado
            Chain-->>AvSvc: { sanitizedBuffer, verifiedMime, ext }
            AvSvc->>Storage: removeUserAvatars(userId)
            Storage-->>AvSvc: removedPaths[]
            AvSvc->>Storage: uploadAvatarObject("avatars/{userId}/avatar.{ext}", sanitizedBuffer, verifiedMime)
            Storage-->>AvSvc: { path }
            AvSvc->>Storage: getPublicUrl(path)
            Storage-->>AvSvc: { publicUrl }
            AvSvc-->>Ctrl: { url: publicUrl, path }
            Ctrl->>UserRepo: updateProfileSafe(userId, { avatar_url: publicUrl })
            UserRepo->>UserEnt: updateProfile(userId, { avatar_url: publicUrl })
            UserEnt->>DB: updateUserRow(userId, { avatar_url: publicUrl })
            DB-->>UserEnt: updatedUserRow
            UserEnt->>UserEnt: new(updatedUserRow)
            UserEnt-->>UserRepo: UserEnt
            UserRepo-->>Ctrl: updatedProfileDTO
            Ctrl->>Audit: logEvent(userId, "USER_AVATAR_UPDATED", userId, ipAddress, { path })
            Audit->>AuditEnt: create(auditData)
            AuditEnt->>DB: insertAuditLog(auditData)
            DB-->>AuditEnt: auditRow
            AuditEnt->>AuditEnt: new(auditRow)
            AuditEnt-->>Audit: auditId
            Ctrl-->>UI: mostrarResultado(200 OK { data: { avatarUrl: publicUrl } })
        end
        opt DELETE /api/auth/me/avatar (Eliminación de avatar)
            UI->>MW: DELETE /api/auth/me/avatar
            MW->>Ctrl: eliminarAvatar(userId, ipAddress)
            Ctrl->>AvSvc: eliminarAvatarUsuario(userId)
            AvSvc->>Storage: removeUserAvatars(userId)
            Storage-->>AvSvc: removedPaths[]
            AvSvc-->>Ctrl: storageCleared: true
            Ctrl->>UserRepo: updateProfileSafe(userId, { avatar_url: null })
            UserRepo->>DB: updateUserRow(userId, { avatar_url: null })
            Ctrl->>Audit: logEvent(userId, "USER_AVATAR_DELETED", userId, ipAddress, {})
            Audit->>DB: insertAuditLog(auditData)
            Ctrl-->>UI: mostrarResultado(200 OK { data: { avatarUrl: null } })
        end
    end

    %% ===== FLUJO 2B: EXPORTACION GDPR (PORTABILIDAD) =====
    rect rgb(245, 248, 255)
        Note over UI,DB: Flujo 2B — Exportación Portátil de Datos GDPR (GET /api/users/me/export o /api/users/export)
        UI->>MW: GET /api/users/me/export
        MW->>Ctrl: ejecutarOperacionGdpr(userId, "EXPORT_USER_DATA", ipAddress)
        Ctrl->>Dec: execute(userId, { ipAddress, action: "USER_DATA_EXPORTED" })
        Dec->>UserRepo: exportAllUserData(userId)
        UserRepo->>DB: queryUserById(userId) + datos asociados
        Dec->>KeyRepo: findActiveByUserId(userId)
        KeyRepo->>DB: SELECT consumer_api_keys (metadatos sin hash)
        Dec->>Audit: logEvent(userId, "USER_DATA_EXPORTED", userId, ipAddress, {})
        Audit->>DB: insertAuditLog(auditData)
        Dec-->>Ctrl: exportBundle
        Ctrl-->>UI: mostrarResultado(200 OK { exportBundle })
    end

    %% ===== FLUJO 3: DERECHO AL OLVIDO GDPR COMPLETO =====
    rect rgb(255, 245, 245)
        Note over UI,DB: Flujo 3 — Derecho al Olvido GDPR (Decorator + Template Method + Command)
        UI->>MW: solicitarDerechoAlOlvido(confirmToken)
        MW->>MW: requireAuth(req)
        MW->>AuthB: verifyJwt(bearerToken)
        AuthB-->>MW: jwtClaims { sub: userId }
        MW->>Ctrl: ejecutarOperacionGdpr(userId, "RIGHT_TO_ERASURE", ipAddress)
        Ctrl->>Dec: execute(userId, { ipAddress, action: "USER_DATA_ANONYMIZED" })
        Dec->>Cmd: execute(userId, ctx)
        Cmd->>Cmd: validarPrecondiciones(userId, ctx)
        Cmd->>UserRepo: findById(userId)
        UserRepo->>UserEnt: findById(userId)
        UserEnt->>DB: queryUserById(userId)
        DB-->>UserEnt: userRow { id, credits, avatar_url }
        UserEnt->>UserEnt: new(userRow)
        UserEnt-->>UserRepo: UserEnt
        UserRepo-->>Cmd: UserEnt
        Cmd->>EscrowEnt: countActiveByUserId(userId)
        EscrowEnt->>DB: countActiveEscrowHolds(userId)
        DB-->>EscrowEnt: activeEscrowCount
        EscrowEnt-->>Cmd: activeEscrowCount

        alt activeEscrowCount > 0 (retenciones de Escrow en curso)
            Cmd-->>Dec: ConflictError(409, "ACTIVE_ESCROW_HOLDS_EXIST")
            Dec->>Audit: logEvent(userId, "GDPR_ERASURE_BLOCKED_ESCROW", userId, ipAddress, { activeEscrowCount })
            Audit->>AuditEnt: create(auditData)
            AuditEnt->>DB: insertAuditLog(auditData)
            DB-->>AuditEnt: auditRow
            AuditEnt->>AuditEnt: new(auditRow)
            AuditEnt-->>Audit: auditId
            Dec-->>Ctrl: error 409 Conflict
            Ctrl-->>UI: mostrarResultado(409 Conflict { code: "ACTIVE_ESCROW_HOLDS_EXIST" })
        else activeEscrowCount == 0 (elegible para olvido)
            Cmd->>Cmd: doExecute(userId, ctx)
            opt UserEnt.credits > 0 (cierre contable en ledger)
                Cmd->>TxEnt: createClosure({ user_id: userId, amount: -credits, balance_after: 0, type: "gdpr_account_closure", idempotency_key })
                TxEnt->>DB: insertClosureTransaction({ user_id: userId, amount: -credits, balance_after: 0, type: "gdpr_account_closure", idempotency_key })
                DB-->>TxEnt: txRow
                TxEnt->>TxEnt: new(txRow)
                TxEnt-->>Cmd: closureTxId
            end
            Cmd->>KeyRepo: revokeAllByUserId(userId)
            KeyRepo->>KeyEnt: revokeAllByUserId(userId)
            KeyEnt->>DB: revokeConsumerApiKeys(userId)
            DB-->>KeyEnt: revokedCount
            KeyEnt-->>KeyRepo: revokedCount
            KeyRepo-->>Cmd: revokedCount
            Cmd->>AvSvc: eliminarAvatarUsuario(userId)
            AvSvc->>Storage: removeUserAvatars(userId)
            Storage-->>AvSvc: removedPaths[]
            AvSvc-->>Cmd: storageCleared: true
            Cmd->>UserRepo: anonymizeUserAtomic(userId, anonymizedPayload)
            Note right of UserRepo: anonymizedPayload incluye avatar_url: null,<br/>contributor_mode: false, skills: [], credits: 0,<br/>anonymized_at: now()
            UserRepo->>UserEnt: anonymizeAtomic(userId, anonymizedPayload)
            UserEnt->>DB: executeAtomicGdprAnonymize(userId, anonymizedPayload)
            DB-->>UserEnt: anonymizedRow
            UserEnt->>UserEnt: new(anonymizedRow)
            UserEnt-->>UserRepo: { anonymized: true, anonymizedAt }
            UserRepo-->>Cmd: anonymizeResult
            Cmd->>AuthB: deleteAuthUser(userId)
            AuthB-->>Cmd: authDeleted: true
            Cmd->>Cmd: construirRecibo(userId, { revokedCount, closureTxId, authDeleted })
            Cmd-->>Dec: gdprReceipt
            Dec->>Audit: logEvent(userId, "USER_DATA_ANONYMIZED", userId, ipAddress, { revokedCount, closureTxId, authDeleted: true })
            Audit->>AuditEnt: create(auditData)
            AuditEnt->>DB: insertAuditLog(auditData)
            DB-->>AuditEnt: auditRow
            AuditEnt->>AuditEnt: new(auditRow)
            AuditEnt-->>Audit: auditId
            Dec-->>Ctrl: gdprReceipt
            Ctrl-->>UI: mostrarResultado(200 OK { receipt: gdprReceipt })
        end
    end
    %% [OPT-FASES-TAIL] Fase 0/1 — Prefijo unico del limitador, pre-limiter de IP y apagado limpio
    rect rgb(250, 245, 255)
        Note over MW,Redis: Fase 0 — authRateLimiter cubre TODAS las rutas de CU21 porque auth.routes.js hace router.use(authRateLimiter) sobre RedisCache
        MW->>Redis: incrementWindowAtomic("ratelimit:auth:<ip>", 900) — 100 req / 15 min, 1 RTT (script Lua INCR + EXPIRE solo si count == 1)
        Redis-->>MW: count
        alt count <= 100
            MW-->>UI: X-RateLimit-Limit / X-RateLimit-Remaining + continuar
        else Cuota excedida
            MW-->>UI: 429 Too Many Requests (next(error), statusCode 429)
        end
        Note over MW,Redis: El prefijo "auth" aisla el contador: agotar la cuota del plano de identidad no bloquea chat, ingesta, MCP, feedback ni catalogo
        Note over Ctrl,Redis: La key usa req.ip resuelto con app.set("trust proxy", 1) y normalizado (::ffff: recortado), nunca el header crudo x-forwarded-for
        Note over Ctrl,Redis: Fallback en memoria con MAX_MEMORY_ENTRIES = 10000 y purga de expirados cada 60 s (.unref()), clearMemoryRateLimits() no hace Map.clear()
        Note over Ctrl,DB: Fase 1 — SIGTERM/SIGINT en index.js: keyVaultService.stopAutoRefresh() + Neo4jHelper.closeAllDrivers() + LLMHelper.releaseEdgePipelines() + redisCache.disconnect()
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Sesión por cookie `HttpOnly`, micro-caché JWT y rate limit** (`POST/DELETE /api/auth/session`, `ipPreLimiter`, `authRateLimiter`) | **Sin bloqueo BD** (script Lua atómico en Redis `ratelimit:auth:<ip>` y micro-caché JWT RAM `<= 30s` en `authHelpers.js`, `maxSize: 2000`, `userId -> Set<tokenHash>`) | N/A (HTTP cookie / Redis / memoria) | **Eventual (Eventual)** en contadores de tráfico / **Fuerte (Strong)** en emisión/limpieza de cookie `solertis_session` y revocación inmediata (`invalidateJwtToken` / `invalidateJwtUser`, `D21`) | **En Memoria (No Durability)** | Emisión/limpieza atómica de cookie `HttpOnly; Secure; SameSite=Lax` tras `verifyJwt` (revocando al instante el hash en `DELETE /api/auth/session`) y conteo atómico en Redis con fallback en memoria (`MAX_MEMORY_ENTRIES = 10000`) |
| **Actualización de perfil, consentimiento y avatar** (`PATCH /api/auth/me`, `POST/DELETE /api/auth/me/avatar`) | Nivel de **fila** (PK `users.id` en `UserRepository`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | `UserRepository` actualiza fila en `users` (perfil/consentimiento/`avatar_url`) + registro *append-only* en `audit_logs`; compensación sobre Storage si falla la persistencia en BD |
| **Exportación portátil GDPR** (`GET /api/users/me/export`) | Sin bloqueo exclusivo (lectura snapshot consistente por sentencia en `users`, `consumer_api_keys`, `escrow_holds`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | Lectura consolidada vía `UserRepository` + inserción *append-only* de `USER_DATA_EXPORTED` en `audit_logs` |
| **Derecho al Olvido GDPR** (`DELETE /api/users/me` — `DeleteAccountGdprCommand`) | Nivel de **fila** (`FOR UPDATE` / bloqueo de fila sobre `users`, verificación previa de `escrow_holds` activos y revocación en `consumer_api_keys`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | `UserRepository.anonymizeProfile` (`anonymizeUserAtomic`) anonimiza `users`, revoca `consumer_api_keys`, asienta cierre *append-only* en `transactions` (si `credits > 0`), registra `USER_DATA_ANONYMIZED` en `audit_logs` y ejecuta purga en Storage + `SupabaseAuthBoundary.deleteAuthUser` |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `ProfilePrivacyUI`, `Database`, `SupabaseAuthBoundary` y `SupabaseStorageBoundary`.
> - **`<<interface>>`**: `IAvatarValidationHandler` e `IGdprOperation`.
> - **`<<control>>`**: `control_GestionarPerfilYPrivacidadGDPR` (Facade y fabricación pura), `AuthMiddleware`, `AuditLogService`, `UserRepository`, `ApiKeyRepository`, `AvatarService`, `FileSizeGuard`, `MagicBytesGuard`, `ImageSanitizer`, `AbstractGdprOperation`, `ExportUserDataOperation`, `DeleteAccountGdprCommand` y `AuditedPrivacyOperationDecorator`.
> - **`<<entity>>`**: `User`, `ConsumerApiKey`, `EscrowHold`, `Transaction` y `AuditLog`.

---

## 6. Persistencia, Infraestructura y Recursos

### Objetos de Base de Datos y Storage ([DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md))

| Tipo | Objeto | Operación en CU21 |
| :--- | :--- | :--- |
| **Tabla** | `public.users` | Lectura por ID, actualización segura de perfil/avatar y anonimización atómica GDPR (`avatar_url = null`, `anonymized_at = now()`). |
| **Tabla** | `public.consumer_api_keys` | Listado de metadatos en exportación GDPR y revocación masiva (`status = 'revoked'`, `revoked_at`) en Derecho al Olvido. |
| **Tabla** | `public.escrow_holds` | Conteo de retenciones activas previo al borrado GDPR (bloquea con `409` si `count > 0`). |
| **Tabla** | `public.transactions` | `INSERT` de asiento de cierre contable (`type = 'gdpr_account_closure'`) cuando el usuario posee saldo positivo al anonimizarse. |
| **Tabla** | `public.audit_logs` | Registro *append-only* de eventos `USER_PROFILE_UPDATED`, `USER_AVATAR_UPDATED`, `GDPR_ERASURE_BLOCKED_ESCROW` y `USER_DATA_ANONYMIZED`. |
| **Storage Bucket** | `avatars/{userId}/*` | Carga de imagen sanitizada (sin EXIF) y purga completa al reemplazar avatar o ejecutar Derecho al Olvido. |

### Infraestructura y Recursos

| Componente | Especificación / Recurso | Función en CU21 |
| :--- | :--- | :--- |
| **Frontend Web** | [02_Vercel_Edge_CDN](../Recursos_hardware/02_Vercel_Edge_CDN.md) (Next.js 16) | Sirve `ProfilePrivacyUI`, envía peticiones con `credentials: "include"` usando cookie `solertis_session`, consume `userService.getUserRags(username)` en `app/profile/[username]/page.tsx` (sin cargar `/api/rags/dashboard`, `D17`) y ejecuta `purgeClientStorageOnSignOut` (`AuthContext.tsx`, `D04`) sobre `localStorage`/`sessionStorage`. |
| **Backend API** | [03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md) (Node.js 22) | Ejecuta `control_GestionarPerfilYPrivacidadGDPR`, `GET /api/users/:username/rags` (`RagNodeRepository.findByCreatorId`, `D17`), micro-caché JWT `<= 30s` con `exp` numérico futuro y revocación inmediata por token/usuario (`authHelpers.js`, `authorize.js`, `securityHelpers.js`; `AdminAuthProxy` excluido, `D21`), validación de *magic bytes* / sanitización EXIF y `authRateLimiter`. |
| **Caché & Rate Limiting** | [05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md) | Mantiene contadores `ratelimit:auth:<ip>` (100 req / 15 min) con fallback acotado en memoria (`MAX_MEMORY_ENTRIES = 10000`). |
| **Base de Datos, Auth & Storage** | [06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md) | Verifica JWTs y elimina identidades (`auth.admin.deleteUser`), aloja avatares y persiste tablas de identidad/auditoría. |
