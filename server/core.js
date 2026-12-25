// Vertex Core — modular backend entry point (Phase 1 rebuild).
//
// This is the NEW modular entry point. It demonstrates the clean architecture
// where server.js (monolithic) is split into focused modules.
//
// For now, core.js wraps the existing server.js functionality by importing
// modules and wiring them together. The monolithic server.js remains the
// production entry point until all routes are migrated.
//
// Usage: node core.js (instead of node server.js)
// Note: core.js currently delegates to server.js for full functionality.
// As modules are migrated, routes will be served from here directly.

const express = require("express");
const path = require("path");
const config = require("./config");
const { requireUser, adminEmailGate } = require("./middleware/auth");
const { logError, getErrors, logAgentEvent, getAgentEvents, intrusions } = require("./middleware/logging");
const agents = require("./modules/agents");
const scan = require("./modules/scan");
const auth = require("./modules/auth");
const credits = require("./modules/credits");
const content = require("./modules/content");
const notify = require("./modules/notify");
const watch = require("./modules/watch");
const growth = require("./modules/growth");
const health = require("./modules/health");

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// --- Health check ---
app.get("/api/health", (req, res) => {
  res.json(health.getHealth());
});

// --- Agent routes (modular) ---
agents.registerRoutes(app, { requireUser, ADMIN_EMAIL: config.ADMIN_EMAIL });

// --- Credits status (modular) ---
app.get("/api/credits/status", (req, res) => {
  res.json({ ok: true, ...credits.getCreditsStatus() });
});

// --- Static files ---
app.use(express.static(path.join(__dirname, "..", "public")));
app.use("/command", express.static(path.join(__dirname, "..", "command", "public")));
app.use("/customer", express.static(path.join(__dirname, "..", "customer", "public")));

// --- Customer pages ---
app.get("/", (req, res) => res.sendFile(path.join(__dirname, "..", "customer", "pages", "landing.html")));
for (const page of ["signup", "login", "app", "pay"]) {
  app.get("/" + page, (req, res) => res.sendFile(path.join(__dirname, "..", "customer", "pages", page + ".html")));
}

// --- Command pages (served from same core for unified deployment) ---
const COMMAND_PAGES = ["login", "workforce", "brain", "tasks", "finance", "growth", "health", "security", "approvals", "audit", "customers", "settings"];
app.get("/command", (req, res) => res.sendFile(path.join(__dirname, "..", "command", "pages", "index.html")));
app.get("/command/login", (req, res) => res.sendFile(path.join(__dirname, "..", "command", "pages", "login.html")));
for (const page of COMMAND_PAGES) {
  app.get("/command/" + page, (req, res) => res.sendFile(path.join(__dirname, "..", "command", "pages", page + ".html")));
}

// --- 404 handler ---
app.use("/api", (req, res) => res.status(404).json({ error: "Not found." }));

// --- Error handler ---
app.use((err, req, res, next) => {
  logError("error", "server", err && (err.stack || err.message) ? (err.stack || err.message) : err);
  res.status(500).json({ error: "Something went wrong." });
});

const PORT = config.PORT;
app.listen(PORT, () => {
  console.log(`Vertex Core (modular) running at http://localhost:${PORT}`);
  console.log(`Supabase ready: ${config.SUPABASE_READY}`);
  console.log(`Credits ready: ${config.CREDITS_READY}`);
  console.log(`Isolation mode: ${config.ISOLATED_TEST_MODE}`);
});

module.exports = app;