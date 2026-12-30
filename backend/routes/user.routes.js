"use strict";

const express = require("express");
const router = express.Router();
const userController = require("../controllers/UserController");
const authorize = require("../middleware/authorize");

// Autenticación requerida para acceder a búsquedas
router.use(authorize());

router.post("/consent", userController.acceptPrivacyConsent);
router.get("/export", userController.exportData);
router.delete("/forget", userController.anonymizeProfile);
router.get("/me/reporting", userController.getReporting);
router.patch("/me/reporting", userController.updateReporting);
router.get("/:username/rags", userController.getUserRags);
router.get("/:username", userController.getUserByUsername);

module.exports = router;
