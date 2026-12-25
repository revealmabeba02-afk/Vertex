// Vertex Command — separate private admin website.
// Runs on port 3001. Completely separate from the customer-facing Vertex app.
// Reuses existing backend APIs via proxy. Read-only by default.

require("dotenv").config({ path: require("path").join(__dirname, ".env") });

const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { entryKeyMiddleware, pinMiddleware, authMiddleware, verifyPin, createPinCookie, isAdminEmail, ADMIN_ENTRY_KEY, ADMIN_PIN, ADMIN_EMAIL } = require("./commandAuth");

const PORT = parseInt(process.env.COMMAND_PORT || "3001", 10);
const VERTEX_BACKEND = (process.env.VERTEX_BACKEND_URL || "http://127.0.0.1:3000").trim();

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// --- Static files ---
const COMMAND_ROOT = path.join(__dirname, "..", "command");
app.use("/command", express.static(path.join(COMMAND_ROOT, "public")));
app.use("/command/assets", express.static(path.join(COMMAND_ROOT, "assets")));

// --- Entry key gate (hidden door) ---
app.use("/", (req, res, next) => {
  // Allow static assets and health check without entry key
  if (req.path.startsWith("/command/") || req.path === "/command" || req.path === "/health") return next();
  // Everything else requires entry key
  return entryKeyMiddleware(req, res, next);
});

// --- Health check ---
app.get("/health", (req, res) => {
  res.json({ ok: true, service: "vertex-command", port: PORT });
});

// --- PIN login page ---
app.get("/command/login", (req, res) => {
  res.sendFile(path.join(COMMAND_ROOT, "pages", "login.html"));
});

app.post("/command/login", (req, res) => {
  const pin = String(req.body?.pin || "").trim();
  if (!verifyPin(pin)) {
    return res.status(403).json({ error: "Incorrect PIN." });
  }
  createPinCookie(res, req);
  return res.json({ ok: true, redirect: "/command" });
});

// --- PIN-protected Command pages ---
app.get("/command", pinMiddleware, (req, res) => {
  res.sendFile(path.join(COMMAND_ROOT, "pages", "index.html"));
});

const COMMAND_PAGES = [
  "workforce", "brain", "tasks", "finance", "growth",
  "health", "security", "approvals", "audit", "customers", "settings"
];

for (const page of COMMAND_PAGES) {
  app.get(`/command/${page}`, pinMiddleware, (req, res) => {
    res.sendFile(path.join(COMMAND_ROOT, "pages", `${page}.html`));
  });
}

// --- API proxy (read-only, whitelisted endpoints) ---
const ALLOWED_GET = [
  "/api/health",
  "/api/admin/stats",
  "/api/admin/analytics",
  "/api/admin/agent-roles",
  "/api/admin/agent-jobs",
  "/api/admin/agent-events",
  "/api/admin/errors",
  "/api/admin/intrusions",
  "/api/admin/users",
  "/api/admin/buyers",
  "/api/admin/orders",
  "/api/admin/broker-accounts",
  "/api/admin/audit-log",
  "/api/admin/q2",
  "/api/admin/q4",
  "/api/admin/health",
  "/api/watch/feed",
  "/api/growth/feed",
  "/api/credits/balance"
];

const ALLOWED_POST = [
  "/api/admin/intrusions/:id/kick",
  "/api/admin/intrusions/auto-kick",
  "/api/admin/orders/:id/mark-paid",
  "/api/admin/credits/adjust",
  "/api/admin/users/ban",
  "/api/brain",
  "/api/brain/phone-test"
];

function isAllowed(method, urlPath) {
  const path = urlPath.split("?")[0];
  if (method === "GET") {
    return ALLOWED_GET.some((p) => {
      // Support path params
      const regex = new RegExp("^" + p.replace(/:[^/]+/g, "[^/]+") + "$");
      return regex.test(path);
    });
  }
  if (method === "POST") {
    return ALLOWED_POST.some((p) => {
      const regex = new RegExp("^" + p.replace(/:[^/]+/g, "[^/]+") + "$");
      return regex.test(path);
    });
  }
  return false;
}

// Proxy middleware for /api/* — requires PIN + Supabase auth
app.all("/api/*", pinMiddleware, authMiddleware, async (req, res) => {
  const method = req.method;
  const urlPath = req.originalUrl;

  if (!isAllowed(method, urlPath)) {
    return res.status(404).json({ error: "Endpoint not available in Command." });
  }

  // Forward to Vertex backend
  const targetUrl = `${VERTEX_BACKEND}${urlPath}`;
  try {
    const headers = {
      "Content-Type": req.headers["content-type"] || "application/json",
      "Authorization": req.headers.authorization || ""
    };
    const fetchOpts = { method, headers, signal: AbortSignal.timeout(15000) };
    if (method !== "GET" && method !== "HEAD" && req.body) {
      fetchOpts.body = JSON.stringify(req.body);
    }
    const r = await fetch(targetUrl, fetchOpts);
    const contentType = r.headers.get("content-type") || "application/json";
    res.status(r.status).set("Content-Type", contentType);
    const text = await r.text();
    res.send(text);
  } catch (err) {
    console.error("Command proxy error:", err.message);
    res.status(502).json({ error: "Backend unavailable." });
  }
});

// --- 404 handler ---
app.use((req, res) => {
  res.status(404).type("html").send("<!DOCTYPE html><html><body><h1>Not Found</h1></body></html>");
});

app.listen(PORT, () => {
  console.log(`Vertex Command running at http://localhost:${PORT}`);
  console.log(`Backend: ${VERTEX_BACKEND}`);
  console.log(`Entry key: ${ADMIN_ENTRY_KEY ? "configured" : "NOT SET"}`);
  console.log(`Admin email: ${ADMIN_EMAIL}`);
});

module.exports = app;