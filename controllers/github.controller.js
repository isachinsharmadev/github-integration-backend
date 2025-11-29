// controllers/github.controller.js
const axios = require("axios");
const Integration = require("../models/Integration");
const githubHelper = require("../helpers/github.helper");

const CLIENT_ID = process.env.GITHUB_CLIENT_ID;
const CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET;
const REDIRECT_URI =
  process.env.GITHUB_REDIRECT_URI ||
  "http://localhost:3000/api/github/callback";

exports.initiateAuth = (req, res) => {
  // Force re-authorization to show org access screen
  const authUrl = `https://github.com/login/oauth/authorize?client_id=${CLIENT_ID}&redirect_uri=${REDIRECT_URI}&scope=repo,read:org,admin:org,read:user,user:email&allow_signup=true`;
  res.redirect(authUrl);
};

exports.handleCallback = async (req, res) => {
  const { code } = req.query;

  if (!code) {
    return res.redirect("http://localhost:4200?error=no_code");
  }

  try {
    // Exchange code for access token
    const tokenResponse = await axios.post(
      "https://github.com/login/oauth/access_token",
      {
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        code,
        redirect_uri: REDIRECT_URI,
      },
      {
        headers: { Accept: "application/json" },
      }
    );

    const accessToken = tokenResponse.data.access_token;

    // Get user info
    const userResponse = await axios.get("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/vnd.github+json",
      },
    });

    const userData = userResponse.data;

    // Store integration
    const integration = await Integration.findOneAndUpdate(
      { userId: userData.id.toString() },
      {
        userId: userData.id.toString(),
        username: userData.login,
        email: userData.email,
        accessToken,
        profileUrl: userData.html_url,
        avatarUrl: userData.avatar_url,
        connectedAt: new Date(),
        isActive: true,
      },
      { upsert: true, new: true }
    );

    // Start background sync
    githubHelper.syncGitHubData(accessToken, userData.login).catch((err) => {
      console.error("Background sync error:", err);
    });

    res.redirect("http://localhost:4200?success=true");
  } catch (error) {
    console.error("GitHub OAuth error:", error.response?.data || error.message);
    res.redirect("http://localhost:4200?error=auth_failed");
  }
};

exports.getIntegrationStatus = async (req, res) => {
  try {
    const integration = await Integration.findOne({ isActive: true }).sort({
      connectedAt: -1,
    });

    if (!integration) {
      return res.json({ connected: false });
    }

    res.json({
      connected: true,
      integration: {
        username: integration.username,
        email: integration.email,
        connectedAt: integration.connectedAt,
        lastSyncedAt: integration.lastSyncedAt,
        avatarUrl: integration.avatarUrl,
        provider: integration.provider,
      },
    });
  } catch (error) {
    console.error("Get status error:", error);
    res.status(500).json({ error: "Failed to get integration status" });
  }
};

exports.removeIntegration = async (req, res) => {
  try {
    await Integration.deleteMany({ isActive: true });

    // Clear all synced data
    const mongoose = require("mongoose");
    const collections = [
      "organizations",
      "repositories",
      "commits",
      "pulls",
      "issues",
      "users",
    ];

    for (const collectionName of collections) {
      await mongoose.connection.db.collection(collectionName).deleteMany({});
    }

    res.json({ success: true, message: "Integration removed successfully" });
  } catch (error) {
    console.error("Remove integration error:", error);
    res.status(500).json({ error: "Failed to remove integration" });
  }
};

exports.resyncIntegration = async (req, res) => {
  try {
    const integration = await Integration.findOne({ isActive: true }).sort({
      connectedAt: -1,
    });

    if (!integration) {
      return res.status(404).json({ error: "No active integration found" });
    }

    // Start background sync
    githubHelper
      .syncGitHubData(integration.accessToken, integration.username)
      .catch((err) => {
        console.error("Resync error:", err);
      });

    // Update last synced time
    integration.lastSyncedAt = new Date();
    await integration.save();

    res.json({ success: true, message: "Resync started" });
  } catch (error) {
    console.error("Resync error:", error);
    res.status(500).json({ error: "Failed to resync integration" });
  }
};

exports.debugSync = async (req, res) => {
  try {
    const mongoose = require("mongoose");
    const integration = await Integration.findOne({ isActive: true }).sort({
      connectedAt: -1,
    });

    if (!integration) {
      return res.json({ error: "No active integration found" });
    }

    // Count documents in each collection
    const collections = [
      "organizations",
      "repositories",
      "commits",
      "pulls",
      "issues",
      "users",
    ];
    const counts = {};

    for (const collectionName of collections) {
      try {
        const count = await mongoose.connection.db
          .collection(collectionName)
          .countDocuments();
        counts[collectionName] = count;
      } catch (e) {
        counts[collectionName] = 0;
      }
    }

    res.json({
      integration: {
        username: integration.username,
        connectedAt: integration.connectedAt,
        lastSyncedAt: integration.lastSyncedAt,
      },
      collections: counts,
      totalRecords: Object.values(counts).reduce((a, b) => a + b, 0),
    });
  } catch (error) {
    console.error("Debug error:", error);
    res.status(500).json({ error: "Failed to get debug info" });
  }
};
