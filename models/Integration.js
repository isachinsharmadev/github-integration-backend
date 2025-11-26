// models/Integration.js
const mongoose = require("mongoose");

const integrationSchema = new mongoose.Schema({
  provider: {
    type: String,
    required: true,
    default: "github",
  },
  userId: {
    type: String,
    required: true,
  },
  username: String,
  email: String,
  accessToken: {
    type: String,
    required: true,
  },
  refreshToken: String,
  profileUrl: String,
  avatarUrl: String,
  connectedAt: {
    type: Date,
    default: Date.now,
  },
  lastSyncedAt: Date,
  isActive: {
    type: Boolean,
    default: true,
  },
});

module.exports = mongoose.model(
  "Integration",
  integrationSchema,
  "github-integration"
);
