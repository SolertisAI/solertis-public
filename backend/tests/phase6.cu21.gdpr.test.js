"use strict";

/**
 * @file tests/phase6.cu21.gdpr.test.js
 * @description Pruebas unitarias e integración para Fase 6.1 — CU21
 * (Gestionar Perfil, Avatar y Privacidad GDPR):
 *   - `control_GestionarPerfilYPrivacidadGDPR` (Facade)
 *   - `AuthService` + `UserService` unificados sobre `UserRepository` (sin `email` ni `preferred_role`)
 *   - `services/user/AvatarService.js` (FileSizeGuard -> MagicBytesGuard -> ImageSanitizer)
 *   - `services/user/DeleteAccountGdprCommand.js` + `AuditedPrivacyOperationDecorator.js`
 */

const express = require("express");
const request = require("supertest");

const {
  AvatarService,
  FileSizeGuard,
  MagicBytesGuard,
  ImageSanitizer,
  MAX_SIZE,
} = require("../services/user/AvatarService");
const {
  DeleteAccountGdprCommand,
  ExportUserDataOperation,
} = require("../services/user/DeleteAccountGdprCommand");
const {
  AuditedPrivacyOperationDecorator,
} = require("../services/user/AuditedPrivacyOperationDecorator");
const {
  ControlGestionarPerfilYPrivacidadGDPR,
  ALLOWED_PROFILE_FIELDS,
} = require("../controls/control_GestionarPerfilYPrivacidadGDPR");
const { redisCache } = require("../lib/redisCache");

// Helpers de buffers binarios válidos
function makeValidPngBuffer(withTextChunk = false) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // Chunk IHDR mínimo (13 bytes data)
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from("IHDR", "ascii");
  const ihdrData = Buffer.alloc(13, 0x00);
  ihdrData.writeUInt32BE(1, 0); // width = 1px (válido en [1..16384])
  ihdrData.writeUInt32BE(1, 4); // height = 1px (válido en [1..16384])
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // color type RGB
  const ihdrCrc = Buffer.alloc(4, 0xaa);

  const parts = [sig, ihdrLen, ihdrType, ihdrData, ihdrCrc];

  if (withTextChunk) {
    const textData = Buffer.from("Author\0SecretEXIFUser", "ascii");
    const textLen = Buffer.alloc(4);
    textLen.writeUInt32BE(textData.length, 0);
    const textType = Buffer.from("tEXt", "ascii");
    const textCrc = Buffer.alloc(4, 0xbb);
    parts.push(textLen, textType, textData, textCrc);
  }

  // Chunk IEND (0 bytes data)
  const iendLen = Buffer.alloc(4, 0);
  const iendType = Buffer.from("IEND", "ascii");
  const iendCrc = Buffer.alloc(4, 0xcc);
  parts.push(iendLen, iendType, iendCrc);

  return Buffer.concat(parts);
}

function makeValidJpegBuffer(withExifApp1 = false) {
  const soi = Buffer.from([0xff, 0xd8]);
  // APP0 (JFIF) — debe conservarse
  const app0Payload = Buffer.from("JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00", "binary");
  const app0Len = Buffer.alloc(2);
  app0Len.writeUInt16BE(app0Payload.length + 2, 0);
  const app0 = Buffer.concat([Buffer.from([0xff, 0xe0]), app0Len, app0Payload]);

  const parts = [soi, app0];

  if (withExifApp1) {
    const exifPayload = Buffer.from("Exif\0\0GPS_COORDS_SECRET_12345", "ascii");
    const app1Len = Buffer.alloc(2);
    app1Len.writeUInt16BE(exifPayload.length + 2, 0);
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), app1Len, exifPayload]);
    parts.push(app1);
  }

  // SOS + scan bytes + EOI
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x11, 0x22, 0xff, 0xd9]);
  parts.push(sos);

  return Buffer.concat(parts);
}

function makeValidWebpBuffer() {
  return Buffer.concat([
    Buffer.from("RIFF", "ascii"),
    Buffer.from([0x14, 0x00, 0x00, 0x00]),
    Buffer.from("WEBP", "ascii"),
    Buffer.from("VP8 ", "ascii"),
    Buffer.alloc(12, 0x00),
  ]);
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. Perfil Seguro — Whitelist sin "email" ni "preferred_role"
// ═══════════════════════════════════════════════════════════════════════════
describe("CU21 — updateProfile strips/rejects email y preferred_role", () => {
  it("ALLOWED_PROFILE_FIELDS no incluye email ni preferred_role", () => {
    expect(ALLOWED_PROFILE_FIELDS).not.toContain("email");
    expect(ALLOWED_PROFILE_FIELDS).not.toContain("preferred_role");
    expect(ALLOWED_PROFILE_FIELDS).not.toContain("credits");
  });

  it("descarta email, preferred_role y credits al actualizar campos válidos y audita USER_PROFILE_UPDATED", async () => {
    const userRepoMock = {
      updateProfileSafe: jest.fn().mockResolvedValue({
        id: "user-1",
        username: "alice",
        bio: "Nueva bio segura",
        email: "alice@real.com",
      }),
      getActivityCounts: jest.fn().mockResolvedValue({
        rags_created: 2,
        contributions_count: 5,
        contributions: 5,
      }),
    };
    const auditMock = {
      logEvent: jest.fn().mockResolvedValue({ ok: true }),
    };

    const ctrl = new ControlGestionarPerfilYPrivacidadGDPR({
      userRepository: userRepoMock,
      auditLogService: auditMock,
    });

    const result = await ctrl.actualizarPerfilSeguro(
      "user-1",
      {
        bio: "Nueva bio segura",
        headline: "AI Engineer",
        email: "attacker@spoof.com",
        preferred_role: "Tecnico",
        credits: 999999,
        socials: { github: "alice-dev" },
      },
      "203.0.113.10"
    );

    expect(userRepoMock.updateProfileSafe).toHaveBeenCalledTimes(1);
    const [, passedUpdates] = userRepoMock.updateProfileSafe.mock.calls[0];
    expect(passedUpdates).toEqual({
      bio: "Nueva bio segura",
      headline: "AI Engineer",
      github: "alice-dev",
    });
    expect(passedUpdates.email).toBeUndefined();
    expect(passedUpdates.preferred_role).toBeUndefined();
    expect(passedUpdates.credits).toBeUndefined();

    expect(result.rags_created).toBe(2);
    expect(result.contributions_count).toBe(5);
    expect(auditMock.logEvent).toHaveBeenCalledWith(
      "user-1",
      "USER_PROFILE_UPDATED",
      "user-1",
      "203.0.113.10",
      { changedFields: ["headline", "bio", "github"] }
    );
  });

  it("rechaza con 400 si el payload solo intenta modificar email y/o preferred_role", async () => {
    const userRepoMock = {
      updateProfileSafe: jest.fn(),
    };
    const auditMock = {
      logEvent: jest.fn(),
    };

    const ctrl = new ControlGestionarPerfilYPrivacidadGDPR({
      userRepository: userRepoMock,
      auditLogService: auditMock,
    });

    await expect(
      ctrl.actualizarPerfilSeguro("user-1", {
        email: "hijack@evil.com",
        preferred_role: "Tecnico",
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      message: "No hay campos válidos para actualizar",
    });

    expect(userRepoMock.updateProfileSafe).not.toHaveBeenCalled();
    expect(auditMock.logEvent).not.toHaveBeenCalled();
  });

  it("ALLOWED_PROFILE_FIELDS no incluye avatar_url y descarta avatar_url malicioso en actualizarPerfilSeguro", async () => {
    expect(ALLOWED_PROFILE_FIELDS).not.toContain("avatar_url");

    const userRepoMock = {
      updateProfileSafe: jest.fn().mockResolvedValue({ id: "user-1", bio: "Ok" }),
      getActivityCounts: jest.fn().mockResolvedValue({ rags_created: 0, contributions_count: 0 }),
    };
    const auditMock = {
      logEvent: jest.fn().mockResolvedValue({ ok: true }),
    };
    const ctrl = new ControlGestionarPerfilYPrivacidadGDPR({
      userRepository: userRepoMock,
      auditLogService: auditMock,
    });

    await ctrl.actualizarPerfilSeguro("user-1", {
      bio: "Ok",
      avatar_url: "javascript:alert(1)",
    });

    expect(userRepoMock.updateProfileSafe).toHaveBeenCalledTimes(1);
    const [, passedUpdates] = userRepoMock.updateProfileSafe.mock.calls[0];
    expect(passedUpdates).toEqual({ bio: "Ok" });
    expect(passedUpdates.avatar_url).toBeUndefined();

    userRepoMock.updateProfileSafe.mockClear();
    await expect(
      ctrl.actualizarPerfilSeguro("user-1", {
        avatar_url: "javascript:alert(1)",
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: "NO_VALID_PROFILE_FIELDS",
    });
    expect(userRepoMock.updateProfileSafe).not.toHaveBeenCalled();
  });

  it.each(["https://solertis.dev", "http://solertis.dev"])(
    "permite website válido con esquema seguro: %s",
    async (website) => {
      const userRepoMock = {
        updateProfileSafe: jest.fn().mockResolvedValue({ id: "user-1", website }),
        getActivityCounts: jest.fn().mockResolvedValue({ rags_created: 0, contributions_count: 0 }),
      };
      const auditMock = {
        logEvent: jest.fn().mockResolvedValue({ ok: true }),
      };
      const ctrl = new ControlGestionarPerfilYPrivacidadGDPR({
        userRepository: userRepoMock,
        auditLogService: auditMock,
      });

      await ctrl.actualizarPerfilSeguro("user-1", { website });

      expect(userRepoMock.updateProfileSafe).toHaveBeenCalledWith("user-1", { website });
    }
  );

  it.each([null, "   "])(
    "normaliza website %j a null para permitir limpiar el campo",
    async (website) => {
      const userRepoMock = {
        updateProfileSafe: jest.fn().mockResolvedValue({ id: "user-1", website: null }),
        getActivityCounts: jest.fn().mockResolvedValue({ rags_created: 0, contributions_count: 0 }),
      };
      const auditMock = {
        logEvent: jest.fn().mockResolvedValue({ ok: true }),
      };
      const ctrl = new ControlGestionarPerfilYPrivacidadGDPR({
        userRepository: userRepoMock,
        auditLogService: auditMock,
      });

      await ctrl.actualizarPerfilSeguro("user-1", { website });

      expect(userRepoMock.updateProfileSafe).toHaveBeenCalledWith("user-1", { website: null });
    }
  );

  it.each([
    ["esquema javascript", "javascript:alert(1)"],
    ["esquema data", "data:text/html,<script>alert(1)</script>"],
    ["esquema ftp", "ftp://ejemplo.com"],
    ["credenciales embebidas", "https://solertis.io@evil.com"],
    ["longitud > 2048", `https://solertis.dev/${"a".repeat(2040)}`],
  ])(
    "rechaza website inseguro o inválido (%s) con 400 INVALID_WEBSITE_URL sin llamar a updateProfileSafe",
    async (_label, website) => {
      const userRepoMock = {
        updateProfileSafe: jest.fn(),
      };
      const auditMock = {
        logEvent: jest.fn(),
      };
      const ctrl = new ControlGestionarPerfilYPrivacidadGDPR({
        userRepository: userRepoMock,
        auditLogService: auditMock,
      });

      await expect(
        ctrl.actualizarPerfilSeguro("user-1", { website })
      ).rejects.toMatchObject({
        statusCode: 400,
        code: "INVALID_WEBSITE_URL",
      });

      expect(userRepoMock.updateProfileSafe).not.toHaveBeenCalled();
      expect(auditMock.logEvent).not.toHaveBeenCalled();
    }
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. AvatarService — Chain of Responsibility
//    (FileSizeGuard -> MagicBytesGuard -> ImageSanitizer)
// ═══════════════════════════════════════════════════════════════════════════
describe("CU21 — AvatarService (Chain of Responsibility)", () => {
  function createMockStorageSupabase() {
    const uploadFn = jest.fn().mockResolvedValue({ error: null });
    const listFn = jest.fn().mockResolvedValue({ data: [], error: null });
    const removeFn = jest.fn().mockResolvedValue({ error: null });
    const getPublicUrlFn = jest.fn().mockImplementation((path) => ({
      data: { publicUrl: `https://storage.supabase.local/${path}` },
    }));

    return {
      client: {
        storage: {
          from: jest.fn().mockReturnValue({
            upload: uploadFn,
            list: listFn,
            remove: removeFn,
            getPublicUrl: getPublicUrlFn,
          }),
        },
      },
      uploadFn,
      listFn,
      removeFn,
    };
  }

  it("FileSizeGuard rechaza archivos que superan 2 MB (400 AVATAR_TOO_LARGE)", async () => {
    const { client, uploadFn } = createMockStorageSupabase();
    const svc = new AvatarService({ supabaseClient: client });
    const oversized = Buffer.alloc(MAX_SIZE + 1024, 0xff);

    await expect(svc.procesarYSubirAvatar("user-1", oversized, "image/jpeg")).rejects.toMatchObject({
      statusCode: 400,
      code: "AVATAR_TOO_LARGE",
    });
    expect(uploadFn).not.toHaveBeenCalled();
  });

  it("MagicBytesGuard rechaza SVG disfrazado como image/png (400 INVALID_MAGIC_BYTES)", async () => {
    const { client, uploadFn } = createMockStorageSupabase();
    const svc = new AvatarService({ supabaseClient: client });
    const svgPayload = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>', "utf8");

    await expect(svc.procesarYSubirAvatar("user-1", svgPayload, "image/png")).rejects.toMatchObject({
      statusCode: 400,
      code: "INVALID_MAGIC_BYTES",
    });
    expect(uploadFn).not.toHaveBeenCalled();
  });

  it("MagicBytesGuard rechaza HTML disfrazado como image/jpeg (400 INVALID_MAGIC_BYTES)", async () => {
    const { client } = createMockStorageSupabase();
    const svc = new AvatarService({ supabaseClient: client });
    const htmlPayload = Buffer.from("<html><body><script>alert(1)</script></body></html>", "utf8");

    await expect(svc.procesarYSubirAvatar("user-1", htmlPayload, "image/jpeg")).rejects.toMatchObject({
      statusCode: 400,
      code: "INVALID_MAGIC_BYTES",
    });
  });

  it("acepta PNG válido, elimina chunk tEXt y sube con contentType image/png y path sanitizado", async () => {
    const { client, uploadFn } = createMockStorageSupabase();
    const svc = new AvatarService({ supabaseClient: client });
    const pngWithText = makeValidPngBuffer(true);
    expect(pngWithText.toString("ascii")).toContain("SecretEXIFUser");

    const res = await svc.procesarYSubirAvatar("../../user-42", pngWithText, "application/octet-stream");

    expect(res.verifiedMime).toBe("image/png");
    expect(res.path).toBe("avatars/user-42/avatar.png");
    expect(uploadFn).toHaveBeenCalledTimes(1);
    const [uploadedPath, uploadedBuf, uploadOpts] = uploadFn.mock.calls[0];
    expect(uploadedPath).toBe("avatars/user-42/avatar.png");
    expect(uploadOpts.contentType).toBe("image/png");
    expect(uploadedBuf.toString("ascii")).not.toContain("SecretEXIFUser");
  });

  it("acepta JPEG válido, elimina segmento EXIF APP1 y conserva JFIF", async () => {
    const { client, uploadFn } = createMockStorageSupabase();
    const svc = new AvatarService({ supabaseClient: client });
    const jpegWithExif = makeValidJpegBuffer(true);
    expect(jpegWithExif.toString("ascii")).toContain("GPS_COORDS_SECRET_12345");

    const res = await svc.procesarYSubirAvatar("user-99", jpegWithExif, "image/jpeg");

    expect(res.verifiedMime).toBe("image/jpeg");
    expect(res.path).toBe("avatars/user-99/avatar.jpg");
    const [, uploadedBuf, uploadOpts] = uploadFn.mock.calls[0];
    expect(uploadOpts.contentType).toBe("image/jpeg");
    expect(uploadedBuf.toString("ascii")).not.toContain("GPS_COORDS_SECRET_12345");
    expect(uploadedBuf.toString("ascii")).toContain("JFIF");
  });

  it("acepta WebP válido por magic bytes RIFF....WEBP", async () => {
    const { client } = createMockStorageSupabase();
    const svc = new AvatarService({ supabaseClient: client });
    const webp = makeValidWebpBuffer();

    const res = await svc.procesarYSubirAvatar("user-7", webp, "image/webp");
    expect(res.verifiedMime).toBe("image/webp");
    expect(res.path).toBe("avatars/user-7/avatar.webp");
  });

  it("control.subirAvatarValidado ejecuta rollback en Storage si falla el UPDATE en BD", async () => {
    const avatarSvcMock = {
      procesarYSubirAvatar: jest.fn().mockResolvedValue({
        url: "https://storage.local/avatars/u1/avatar.png",
        path: "avatars/u1/avatar.png",
        verifiedMime: "image/png",
      }),
      eliminarAvatarUsuario: jest.fn().mockResolvedValue({ cleared: true, removedPaths: ["avatars/u1/avatar.png"] }),
    };
    const userRepoMock = {
      updateProfileSafe: jest.fn().mockRejectedValue(new Error("DB timeout")),
    };
    const auditMock = { logEvent: jest.fn() };

    const ctrl = new ControlGestionarPerfilYPrivacidadGDPR({
      avatarService: avatarSvcMock,
      userRepository: userRepoMock,
      auditLogService: auditMock,
    });

    await expect(
      ctrl.subirAvatarValidado("u1", makeValidPngBuffer(), "image/png", "127.0.0.1")
    ).rejects.toThrow("DB timeout");

    expect(avatarSvcMock.eliminarAvatarUsuario).toHaveBeenCalledWith("u1");
    expect(auditMock.logEvent).not.toHaveBeenCalled();
  });

  it("las guardas individuales (FileSizeGuard, MagicBytesGuard, ImageSanitizer) son componibles", async () => {
    const chain = new FileSizeGuard(1024);
    chain.setNext(new MagicBytesGuard()).setNext(new ImageSanitizer());

    const out = await chain.handle({
      buffer: makeValidPngBuffer(false),
      mimeType: "image/png",
      userId: "u-chain",
    });

    expect(out.verifiedMime).toBe("image/png");
    expect(out.sanitizedFilename).toBe("avatar.png");
    expect(out.storagePath).toBe("avatars/u-chain/avatar.png");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. DeleteAccountGdprCommand + AuditedPrivacyOperationDecorator
// ═══════════════════════════════════════════════════════════════════════════
describe("CU21 — DeleteAccountGdprCommand + AuditedPrivacyOperationDecorator", () => {
  beforeEach(async () => {
    await redisCache.clear();
  });

  it("bloquea con 409 ACTIVE_ESCROW_HOLDS cuando existen escrow_holds activos y registra GDPR_ERASURE_BLOCKED_ESCROW", async () => {
    const supabaseMock = {
      from: jest.fn((table) => {
        if (table === "escrow_holds") {
          return {
            select: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                in: jest.fn().mockResolvedValue({
                  data: [{ id: "hold-1", status: "held" }],
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`No debería consultar tabla ${table} cuando hay escrow activo`);
      }),
      auth: {
        admin: {
          deleteUser: jest.fn(),
        },
      },
    };

    const userRepoMock = {
      findById: jest.fn().mockResolvedValue({ id: "user-held", credits: 100, avatar_url: "https://x/a.png" }),
      anonymizeUserAtomic: jest.fn(),
    };
    const apiKeyRepoMock = {
      revokeAllByUserId: jest.fn(),
    };
    const avatarSvcMock = {
      eliminarAvatarUsuario: jest.fn(),
    };
    const auditMock = {
      logEvent: jest.fn().mockResolvedValue({ ok: true }),
    };

    const cmd = new DeleteAccountGdprCommand({
      supabase: supabaseMock,
      userRepository: userRepoMock,
      apiKeyRepository: apiKeyRepoMock,
      avatarService: avatarSvcMock,
    });
    const decorated = new AuditedPrivacyOperationDecorator(cmd, {
      action: "USER_DATA_ANONYMIZED",
      failureAction: "GDPR_ERASURE_BLOCKED_ESCROW",
      auditLogService: auditMock,
    });

    await expect(
      decorated.execute("user-held", { ipAddress: "198.51.100.5" })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "ACTIVE_ESCROW_HOLDS",
      activeEscrowCount: 1,
    });

    expect(apiKeyRepoMock.revokeAllByUserId).not.toHaveBeenCalled();
    expect(avatarSvcMock.eliminarAvatarUsuario).not.toHaveBeenCalled();
    expect(userRepoMock.anonymizeUserAtomic).not.toHaveBeenCalled();
    expect(supabaseMock.auth.admin.deleteUser).not.toHaveBeenCalled();

    expect(auditMock.logEvent).toHaveBeenCalledWith(
      "user-held",
      "GDPR_ERASURE_BLOCKED_ESCROW",
      "user-held",
      "198.51.100.5",
      expect.objectContaining({
        code: "ACTIVE_ESCROW_HOLDS",
        statusCode: 409,
        activeEscrowCount: 1,
      })
    );
  });

  it("en cuenta limpia: asienta cierre append-only en transactions, revoca API keys + RedisCache, limpia Storage, anonimiza users, borra en Supabase Auth y audita", async () => {
    const userId = "user-clean-1234";
    const txInserts = [];
    const txUpdates = [];
    const keyUpdates = [];
    const anonymizedPayloads = [];

    // Sembrar dos API keys en RedisCache para verificar invalidación real
    await redisCache.setEx("apikey:hash:hash-key-1", 60, { id: "k1", user_id: userId });
    await redisCache.setEx("apikey:hash:hash-key-2", 60, { id: "k2", user_id: userId });
    expect(await redisCache.get("apikey:hash:hash-key-1")).not.toBeNull();

    const deleteAuthUserMock = jest.fn().mockResolvedValue({ data: {}, error: null });
    const storageListMock = jest.fn().mockResolvedValue({
      data: [{ name: "avatar.png" }],
      error: null,
    });
    const storageRemoveMock = jest.fn().mockResolvedValue({ error: null });

    const supabaseMock = {
      from: jest.fn((table) => {
        if (table === "escrow_holds") {
          return {
            select: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                in: jest.fn().mockResolvedValue({ data: [], error: null }),
              }),
            }),
          };
        }
        if (table === "transactions") {
          return {
            insert: jest.fn().mockImplementation((payload) => {
              txInserts.push(payload);
              return Promise.resolve({ error: null });
            }),
            update: jest.fn().mockImplementation((payload) => {
              txUpdates.push(payload);
              return { eq: jest.fn().mockResolvedValue({ error: null }) };
            }),
          };
        }
        if (table === "consumer_api_keys") {
          return {
            select: jest.fn().mockReturnValue({
              eq: jest.fn().mockResolvedValue({
                data: [
                  { id: "k1", api_key_hash: "hash-key-1", status: "active" },
                  { id: "k2", api_key_hash: "hash-key-2", status: "active" },
                ],
                error: null,
              }),
            }),
            update: jest.fn().mockImplementation((payload) => {
              keyUpdates.push(payload);
              return { eq: jest.fn().mockResolvedValue({ error: null }) };
            }),
          };
        }
        throw new Error(`Tabla inesperada: ${table}`);
      }),
      storage: {
        from: jest.fn().mockReturnValue({
          list: storageListMock,
          remove: storageRemoveMock,
        }),
      },
      auth: {
        admin: {
          deleteUser: deleteAuthUserMock,
        },
      },
    };

    const userRepoMock = {
      findById: jest.fn().mockResolvedValue({
        id: userId,
        username: "carlos",
        email: "carlos@solertis.io",
        credits: 250,
        avatar_url: "https://storage.local/avatars/user-clean-1234/avatar.png",
      }),
      anonymizeUserAtomic: jest.fn().mockImplementation(async (_id, payload) => {
        anonymizedPayloads.push(payload);
        return { anonymized: true, viaRpc: false, anonymizedAt: payload.anonymized_at };
      }),
    };

    // Usar la lógica real de ApiKeyRepository.revokeAllByUserId conectada al supabaseMock
    const apiKeyRepoReal = require("../repositories/ApiKeyRepository");
    const apiKeyRepoBound = Object.create(apiKeyRepoReal);
    apiKeyRepoBound.supabase = supabaseMock;

    const avatarSvcReal = new AvatarService({ supabaseClient: supabaseMock });
    const auditMock = {
      logEvent: jest.fn().mockResolvedValue({ ok: true }),
    };

    const cmd = new DeleteAccountGdprCommand({
      supabase: supabaseMock,
      userRepository: userRepoMock,
      apiKeyRepository: apiKeyRepoBound,
      avatarService: avatarSvcReal,
    });
    const decorated = new AuditedPrivacyOperationDecorator(cmd, {
      action: "USER_DATA_ANONYMIZED",
      failureAction: "GDPR_ERASURE_BLOCKED_ESCROW",
      auditLogService: auditMock,
    });

    const receipt = await decorated.execute(userId, {
      ipAddress: "203.0.113.77",
      idempotencyKey: "gdpr-req-001",
    });

    // 1. Asiento contable de cierre append-only en `transactions` (nunca UPDATE)
    expect(txUpdates).toHaveLength(0);
    expect(txInserts).toHaveLength(1);
    expect(txInserts[0]).toMatchObject({
      user_id: userId,
      amount: -250,
      balance_after: 0,
      type: "gdpr_account_closure",
      idempotency_key: "gdpr-req-001",
    });

    // 2. Revocación de consumer_api_keys + invalidación en RedisCache
    expect(keyUpdates).toHaveLength(1);
    expect(keyUpdates[0].status).toBe("revoked");
    expect(keyUpdates[0].revoked_at).toBeDefined();
    expect(await redisCache.get("apikey:hash:hash-key-1")).toBeNull();
    expect(await redisCache.get("apikey:hash:hash-key-2")).toBeNull();

    // 3. Limpieza de avatar en Supabase Storage
    expect(storageListMock).toHaveBeenCalledWith(`avatars/${userId}`);
    expect(storageRemoveMock).toHaveBeenCalledWith([`avatars/${userId}/avatar.png`]);

    // 4. Anonimización de fila `users`
    expect(anonymizedPayloads).toHaveLength(1);
    expect(anonymizedPayloads[0]).toMatchObject({
      username: `deleted_user_${userId.substring(0, 8)}`,
      email: `deleted_user_${userId}@solertis.local`,
      avatar_url: null,
      contributor_mode: false,
      skills: [],
      credits: 0,
      privacy_consent: false,
    });
    expect(anonymizedPayloads[0].anonymized_at).toBeDefined();

    // 5. Eliminación de usuario en Supabase Auth
    expect(deleteAuthUserMock).toHaveBeenCalledWith(userId);

    // 6. Auditoría vía AuditedPrivacyOperationDecorator
    expect(auditMock.logEvent).toHaveBeenCalledWith(
      userId,
      "USER_DATA_ANONYMIZED",
      userId,
      "203.0.113.77",
      expect.objectContaining({
        anonymized: true,
        revokedApiKeysCount: 2,
        closureTransactionRecorded: true,
        storageCleared: true,
        authDeleted: true,
      })
    );

    // Recibo de cumplimiento
    expect(receipt).toMatchObject({
      userId,
      anonymized: true,
      revokedApiKeysCount: 2,
      closureTransactionRecorded: true,
      storageCleared: true,
      authDeleted: true,
    });
  });

  it("ExportUserDataOperation + AuditedPrivacyOperationDecorator incluye api_keys y escrow_holds y audita USER_DATA_EXPORTED", async () => {
    const supabaseMock = {
      from: jest.fn((table) => ({
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockResolvedValue({
            data: table === "escrow_holds" ? [{ id: "h1", status: "settled", amount_cents: 10 }] : [],
            error: null,
          }),
        }),
      })),
    };
    const userRepoMock = {
      findById: jest.fn().mockResolvedValue({ id: "u-exp", username: "elena", email: "elena@test.com" }),
    };
    const apiKeyRepoMock = {
      findActiveByUserId: jest.fn().mockResolvedValue([{ id: "k1", api_key_prefix: "sk-rag-1234", status: "active" }]),
    };
    const badgeSvcMock = {
      getUserBadges: jest.fn().mockResolvedValue([]),
    };
    const auditMock = {
      logEvent: jest.fn().mockResolvedValue({ ok: true }),
    };

    const op = new ExportUserDataOperation({
      supabase: supabaseMock,
      userRepository: userRepoMock,
      apiKeyRepository: apiKeyRepoMock,
      badgeService: badgeSvcMock,
    });
    const decorated = new AuditedPrivacyOperationDecorator(op, {
      action: "USER_DATA_EXPORTED",
      auditLogService: auditMock,
    });

    const exported = await decorated.execute("u-exp", { ipAddress: "10.0.0.1" });

    expect(exported.profile.username).toBe("elena");
    expect(exported.api_keys).toHaveLength(1);
    expect(exported.escrow_holds).toHaveLength(1);
    expect(exported.exported_at).toBeDefined();
    expect(auditMock.logEvent).toHaveBeenCalledWith(
      "u-exp",
      "USER_DATA_EXPORTED",
      "u-exp",
      "10.0.0.1",
      expect.objectContaining({ exportedAt: exported.exported_at })
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. Integración HTTP Express (AuthController + UserController delegando a Facade)
// ═══════════════════════════════════════════════════════════════════════════
describe("CU21 — Integración HTTP con AuthController y UserController", () => {
  it("PATCH /api/auth/me retorna 400 cuando solo se envían email y preferred_role", async () => {
    const authController = require("../controllers/AuthController");
    const errorHandler = require("../middleware/errorHandler");

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: "user-http-1" };
      next();
    });
    app.patch("/api/auth/me", authController.updateMe);
    app.use(errorHandler);

    const res = await request(app)
      .patch("/api/auth/me")
      .send({ email: "spoof@evil.com", preferred_role: "Tecnico" });

    expect(res.statusCode).toBe(400);
  });
});
