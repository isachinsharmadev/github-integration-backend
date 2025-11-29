// routes/data.routes.js
const express = require("express");
const router = express.Router();
const dataController = require("../controllers/data.controller");

// Get available collections
router.get("/collections", dataController.getCollections);

// Get data from specific collection with pagination, sorting, filtering
// Supports both GET (query params) and POST (request body)
router.get("/collection/:name", dataController.getCollectionData);
router.post("/collection/:name", dataController.getCollectionData);

// Get collection schema/fields
router.get("/collection/:name/fields", dataController.getCollectionFields);

module.exports = router;
