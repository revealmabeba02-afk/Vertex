// Vertex Command — separate private admin website.
// Runs on port 3001 locally. Completely separate from the customer-facing Vertex app.
// Reuses existing backend APIs via proxy. Read-only by default.

require("dotenv").config({ path: require("path").join(__dirname, ".env") });

const express = require("express");
const path = require("path");
const commandProof = require("./commandProof");
const { entryKeyMiddleware, authMiddleware, isAdminEmail, ADMIN_ENTRY_KEY, ADMIN_EMAIL } = require("./commandAuth");

// Local runs must not inherit PORT from server/.env (the backend's port).
// COMMAND_PORT wins locally; hosting platforms (Render sets RENDER=true) use PORT.
const PLATFORM_PORT = process.env.RENDER ? process.env.PORT : "";
const PORT = parseInt(process.env.COMMAND_PORT || PLATFORM_PORT || "3001", 10);

// Locally the backend reads PORT from the same server/.env, so default the
// proxy target to that port. VERTEX_BACKEND_URL overrides it explicitly.
const VERTEX_BACKEND = (process.env.VERTEX_BACKEND_URL || `http://127.0.0.1:${process.env.PORT || 3000}`).trim();

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// --- Health check (public, no data) ---
app.get("/health", (req, res) => {
  res.json({ ok: true, service: "vertex-command", port: PORT });
});

// --- Public Supabase client config (anon key is public, same as live /config.js) ---
// Served before the entry gate so the login page can always initialise
// Supabase after the owner has passed the hidden door.
app.get("/config.js", (req, res) => {
  const cfg = {
    supabaseUrl: (process.env.SUPABASE_URL || "").trim(),
    supabaseAnonKey: (process.env.SUPABASE_ANON_KEY || "").trim(),
    ready: Boolean((process.env.SUPABASE_URL || "").trim() && (process.env.SUPABASE_ANON_KEY || "").trim()),
    command: true
  };
  res.type("application/javascript").set("Cache-Control", "no-store").send("window.APP_CONFIG = " + JSON.stringify(cfg) + ";\n");
});

// --- Entry key gate (hidden door) ---
// Everything below (pages, static assets, API proxy) requires the signed
// entry cookie set by visiting /<ADMIN_ENTRY_KEY>.
app.use("/", entryKeyMiddleware);

// --- Static files ---
const COMMAND_ROOT = path.join(__dirname, "..", "command");
app.use("/command", express.static(path.join(COMMAND_ROOT, "public")));
app.use("/command/assets", express.static(path.join(COMMAND_ROOT, "assets")));

// --- Command pages (Supabase auth enforced client-side + API proxy) ---
app.get("/command/login", (req, res) => {
  res.sendFile(path.join(COMMAND_ROOT, "pages", "login.html"));
});

app.get("/command", (req, res) => {
  res.sendFile(path.join(COMMAND_ROOT, "pages", "index.html"));
});

const COMMAND_PAGES = [
  "workforce", "brain", "tasks", "finance", "growth",
  "health", "security", "approvals", "audit", "customers", "settings"
];

for (const page of COMMAND_PAGES) {
  app.get(`/command/${page}`, (req, res) => {
    res.sendFile(path.join(COMMAND_ROOT, "pages", `${page}.html`));
  });
}

// --- API proxy (whitelisted endpoints only) ---
// Every entry matches a call made by a Command page. Nothing else is reachable.
const ALLOWED_GET = [
  "/api/health",
  "/api/maintenance",
  "/api/admin/stats",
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
  "/api/admin/q3",
  "/api/admin/q4",
  "/api/admin/health",
  "/api/admin/truth",
  "/api/admin/briefing",
  "/api/admin/growth/funnel",
  "/api/admin/support/cases",
  "/api/admin/engine/status",
  "/api/admin/engine/tasks",
  "/api/admin/engine/audit",
  "/api/admin/engine/memory",
  "/api/watch/feed",
  "/api/growth/feed"
];

const ALLOWED_POST = [
  "/api/admin/intrusions/:id/kick",
  "/api/admin/intrusions/auto-kick",
  "/api/admin/orders/:id/mark-paid",
  "/api/admin/credits/adjust",
  "/api/admin/users/ban",
  "/api/admin/agents/chat",
  "/api/admin/engine/delegate",
  "/api/admin/engine/scheduler/start",
  "/api/admin/engine/scheduler/stop",
  "/api/admin/engine/agents/:id/run",
  "/api/admin/engine/agents/:id/start",
  "/api/admin/engine/agents/:id/stop",
  "/api/admin/engine/agents/:id/pause",
  "/api/admin/engine/agents/:id/resume",
  "/api/admin/support/cases/:id/state",
  "/api/admin/support/cases/:id/refund-recommendation"
];

// Owner proof for the backend: HMAC over timestamp + method + URL + the
// owner's Bearer token, keyed by COMMAND_PROXY_SECRET (server-only; never sent
// to the browser). The backend still verifies the Bearer token and ADMIN_EMAIL
// on every route; this replaces the legacy /admin PIN cookie for Command.
const COMMAND_PROXY_SECRET = (process.env.COMMAND_PROXY_SECRET || "").trim();
function signCommandProof(method, urlPath, authorization) {
  return commandProof.sign(COMMAND_PROXY_SECRET, method, urlPath, authorization);
}

function isAllowed(method, urlPath) {
  const path = urlPath.split("?")[0];
  if (method === "GET") {
    return ALLOWED_GET.some((p) => {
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

app.all("/api/*", authMiddleware, async (req, res) => {
  const method = req.method;
  const urlPath = req.originalUrl;

  if (!isAllowed(method, urlPath)) {
    return res.status(404).json({ error: "Endpoint not available in Command." });
  }

  const targetUrl = `${VERTEX_BACKEND}${urlPath}`;
  try {
    const headers = {
      "Content-Type": req.headers["content-type"] || "application/json",
      "Authorization": req.headers.authorization || ""
    };
    const proof = signCommandProof(method, urlPath, headers.Authorization);
    if (proof) headers["X-Vertex-Command"] = proof;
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
  console.log(`Backend owner proof: ${COMMAND_PROXY_SECRET ? "configured" : "NOT SET (backend will reject admin calls)"}`);
  console.log(`Entry key: ${ADMIN_ENTRY_KEY ? "configured" : "NOT SET"}`);
  console.log(`Admin email: ${ADMIN_EMAIL}`);
});
