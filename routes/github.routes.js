// routes/github.routes.js
const express = require("express");
const router = express.Router();
const githubController = require("../controllers/github.controller");

// OAuth routes
router.get("/auth", githubController.initiateAuth);
router.get("/callback", githubController.handleCallback);

// Integration management
router.get("/status", githubController.getIntegrationStatus);
router.delete("/integration", githubController.removeIntegration);
router.post("/resync", githubController.resyncIntegration);

module.exports = router;
