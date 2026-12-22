"use strict";

const express = require("express");
const multer = require("multer");
const router = express.Router();

const authController = require("../controllers/AuthController");
const authorize = require("../middleware/authorize");
const controlPerfilGdpr = require("../controls/control_GestionarPerfilYPrivacidadGDPR");
const rateLimiter = require("../middleware/rateLimiter");

const authRateLimiter = rateLimiter({ windowMs: 15 * 60 * 1000, max: 100, prefix: 'auth' });

// Multer: almacenar en memoria para upload a Supabase Storage
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 }, // 2MB
  fileFilter: (_req, file, cb) => {
    const allowed = ["image/jpeg", "image/png", "image/webp"];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Tipo de archivo no permitido. Usa: image/jpeg, image/png, image/webp"));
    }
  },
});

// Aplicar rate limiting a todas las rutas de autenticación
router.use(authRateLimiter);

// Rutas públicas (sin authorize) para registro e inicio de sesión en el backend si fueran necesarias,
// pero la directiva indica usar registro e inicio de sesión directamente en el cliente de Supabase
// y luego sincronizar el perfil.
// POST /profile: sincroniza el perfil en la BD tras registrarse en Supabase.
// T8: exige autenticación (authorize()) y deriva `id` del token (req.user.id),
// nunca del body. No acepta ni escribe preferred_role (el rol de UI vive en
// localStorage; el default real es el fallback 'Tecnico' de authorize.js).
router.post("/profile", authorize(), async (req, res, next) => {
  try {
    const id = req.user.id;
    const { email, username } = req.body;
    const ipAddress = req.ip || req.headers["x-forwarded-for"] || req.socket?.remoteAddress;

    const { statusCode, body } = await controlPerfilGdpr.sincronizarPerfilInicial(
      id,
      { email, username },
      ipAddress
    );

    return res.status(statusCode).json(body);
  } catch (error) {
    next(error);
  }
});

// Rutas protegidas
router.use(authorize());

// Endpoint Perfil
router.get("/me", authController.getMe);
router.patch("/me", authController.updateMe);

// Endpoint Avatar
router.post("/me/avatar", upload.single("avatar"), authController.uploadAvatar);
router.delete("/me/avatar", authController.deleteAvatar);

module.exports = router;
