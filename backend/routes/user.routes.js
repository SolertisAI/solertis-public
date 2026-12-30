"use strict";

const express = require("express");
const router = express.Router();
const userController = require("../controllers/UserController");
const authorize = require("../middleware/authorize");

// Lectura pública/opcional de RAGs de un perfil (solo públicos a anónimos/terceros; privados solo al dueño)
router.get("/:username/rags", userController.getUserRags);

// Autenticación requerida para el resto de operaciones de usuario
router.use(authorize());

router.post("/consent", userController.acceptPrivacyConsent);
router.get("/export", userController.exportData);
router.delete("/forget", userController.anonymizeProfile);
router.get("/me/reporting", userController.getReporting);
router.patch("/me/reporting", userController.updateReporting);
router.get("/:username", userController.getUserByUsername);

module.exports = router;
