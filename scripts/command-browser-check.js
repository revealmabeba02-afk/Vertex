// Vertex Command — headless browser check (local only, mock backend).
//
// Starts a mock Supabase/backend server plus the real server/command.js, then
// drives headless Chrome through the real owner flow:
//   door -> /command -> /command/login (Supabase initialises from /config.js)
//   -> fresh token: overview shows 13 users, Customers shows real fields
//      (balance 7, 5 scans, No; unknown balance/scans -> em dash, banned Yes)
//   -> expired token + valid refresh: auto-renews and loads Customers
//   -> expired token + rejected refresh: redirects to /command/login
//   -> all 12 Command sections render real backend shapes, every proxied call
//      carries a valid signed owner proof, and the owner buttons work:
//      Brain chat, Security auto-kick + kick, Approvals credit adjust +
//      mark-paid, Customers ban.
//
// Run: node scripts/command-browser-check.js

const http = require("http");
const net = require("net");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { verify: verifyProof } = require("../server/commandProof");

const ROOT = path.join(__dirname, "..");
const SERVER_DIR = path.join(ROOT, "server");
const SHOTS_DIR = path.join(ROOT, "docs", "screenshots");
const ENTRY_KEY = "test-entry-key-7f3c9a2e5b";
const OWNER_EMAIL = "owner@example.test";
const PROXY_SECRET = "test-browser-proxy-secret-0123456789";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? " :: " + detail : "")); }
}
function makeJwt(expSeconds, sub) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return b64({ alg: "HS256", typ: "JWT" }) + "." + b64({ exp: expSeconds, sub: sub || "owner" }) + ".sig";
}
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe"
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p));
}
async function waitFor(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.status) return true; } catch (_) {}
    await sleep(250);
  }
  return false;
}

const nowSec = Math.floor(Date.now() / 1000);
const FRESH_JWT = makeJwt(nowSec + 3600, "fresh");
const EXPIRED_JWT = makeJwt(nowSec - 3600, "expired");
const UNCHANGED_USERS = [
  { id: "11111111-1111-1111-1111-111111111111", email: "alpha@example.test", full_name: "Alpha", created_at: "2026-12-01T00:00:00Z", last_sign_in_at: "2026-12-26T10:00:00Z", banned: false, balance: 7, pair_scans: 2, image_scans: 3, paid_usd: 0, paid_scans: 0 },
  { id: "22222222-2222-2222-2222-222222222222", email: "beta@example.test", full_name: "Beta", created_at: "2026-12-02T00:00:00Z", last_sign_in_at: null, banned: true, balance: null, pair_scans: null, image_scans: null, paid_usd: 0, paid_scans: 0 }
];
const ROSTER = [
  { id: "001", name: "Operator", category: "Operations", role: "ops · money · health", charter: "Monitors platform health, money signals and errors; reports measured facts only.", schedule: "Hourly (schedule, not measured)", permissions: ["read"] },
  { id: "002", name: "Intel", category: "Intelligence", role: "strategy · research", charter: "Researches markets and drafts evidence-backed briefs; never invents numbers or sources.", schedule: "Daily 06:00 UTC (schedule, not measured)", permissions: ["read", "brief"] },
  { id: "003", name: "Warden", category: "Security", role: "provider fallback", charter: "Guards provider fallback, permissions and security audits; never changes production data.", schedule: "On demand (schedule, not measured)", permissions: ["switch_provider"] },
  { id: "004", name: "Watchman", category: "Monitoring", role: "intrusion + market watch", charter: "Watches intrusions and market alerts; escalates to the owner and never acts silently.", schedule: "Continuous (schedule, not measured)", permissions: ["kick", "ban"] },
  { id: "q2", name: "Q2 Drafts", category: "Drafts", role: "drafts only", charter: "Drafts replies and admin summaries for owner approval; never sends them.", schedule: "On demand (schedule, not measured)", permissions: ["draft"] },
  { id: "q3", name: "Q3 Explainer", category: "Explainer", role: "explain only", charter: "Explains scan output in plain language; never gives trade advice.", schedule: "On demand (schedule, not measured)", permissions: ["explain"] },
  { id: "p1", name: "P1 Digest", category: "Inbox", role: "digest only", charter: "Summarises the owner inbox; read-only, never sends or deletes mail.", schedule: "On demand (schedule, not measured)", permissions: ["digest"] },
  { id: "opencode", name: "OpenCode", category: "Engineering", role: "relay", charter: "Advises on code and product through the relay; cannot edit files or deploy.", schedule: "On demand (schedule, not measured)", permissions: ["relay"] },
  { id: "support", name: "Support", category: "Support", role: "tickets", charter: "Triages support tickets and drafts replies; never contacts customers directly.", schedule: "On demand (schedule, not measured)", permissions: ["tickets"] }
];
const TOOLS = {
  "001": [{ name: "health_check", description: "Measured /api/health snapshot", requires: [] }, { name: "error_summary", description: "Recent server errors", requires: [] }, { name: "system_status", description: "Process uptime + memory", requires: [] }],
  "002": [{ name: "research_brief", description: "Market research notes", requires: [] }, { name: "growth_metrics", description: "Growth feed snapshot", requires: [] }],
  "003": [{ name: "provider_status", description: "AI provider readiness", requires: [] }, { name: "security_audit", description: "Security checks", requires: [] }, { name: "permission_check", description: "Agent permission matrix", requires: [] }],
  "004": [{ name: "intrusion_check", description: "Recent blocked requests", requires: [] }, { name: "alert_summary", description: "Recent market alerts", requires: [] }],
  "q2": [{ name: "agent_status", description: "Read-only status lookup", requires: [] }],
  "q3": [{ name: "agent_status", description: "Read-only status lookup", requires: [] }],
  "p1": [{ name: "agent_status", description: "Read-only status lookup", requires: [] }],
  "opencode": [{ name: "agent_status", description: "Read-only status lookup", requires: [] }],
  "support": [{ name: "agent_status", description: "Read-only status lookup", requires: [] }]
};
const SCHEDULED_IDS = ["001", "002", "004"];

function startMock(port) {
  const apiAuths = [];
  const requests = [];
  const t0 = Date.now();
  const isoAgo = (ms) => new Date(t0 - ms).toISOString();
  const state = {
    users: UNCHANGED_USERS.map((u) => ({ ...u })),
    autoKick: false,
    bannedCount: 0,
    intrusionAction: "logged",
    orders: [{ id: "order-12345678", user_id: "11111111-1111-1111-1111-111111111111", email: "alpha@example.test", bundle: "pro", scans: 50, amount_usd: 99, created_at: "2026-12-27T09:00:00Z" }],
    seq: 0,
    connected: new Set(["001", "002", "004", "q2", "support"]),
    connectedAt: { "001": isoAgo(3600000), "002": isoAgo(3000000), "004": isoAgo(2400000), "q2": isoAgo(1800000), "support": isoAgo(1200000) },
    scheduler: { running: true, paused: [] },
    events: [
      { at: isoAgo(12000), fresh: true, agent: "001", ok: true, text: "Money check complete", ms: 120 },
      { at: isoAgo(600000), agent: "004", ok: true, text: "Feed scan complete", ms: 90 },
      { at: isoAgo(7200000), agent: "q2", ok: true, text: "Draft completed", ms: 65 },
      { at: isoAgo(10800000), agent: "support", ok: true, text: "Ticket triage complete", ms: 70 }
    ],
    tasks: {
      queue: [{ id: "t1", status: "assigned", assignedTo: "002", createdBy: "001", title: "Research GBP", createdAt: isoAgo(3600000) }],
      history: [
        { id: "t0", status: "completed", assignedTo: "001", createdBy: "001", title: "Money check", createdAt: isoAgo(4 * 3600000), completedAt: isoAgo(4 * 3600000 - 60000) },
        { id: "t2", status: "failed", assignedTo: "004", createdBy: "002", title: "Feed watcher scan", error: "Provider timeout", createdAt: isoAgo(5 * 3600000), failedAt: isoAgo(5 * 3600000 - 30000) }
      ]
    },
    audit: [
      { id: "a1", at: isoAgo(3600000), action: "task_created", actor: "001", detail: "Research GBP" },
      { id: "a2", at: isoAgo(5 * 3600000), action: "task_failed", actor: "004", detail: "Feed watcher scan failed permanently: Provider timeout" }
    ],
    delegations: [],
    perf: {
      "001": { tasks: 3, successes: 3, failures: 0, totalMs: 360, avgMs: 120, successRate: 100 },
      "004": { tasks: 2, successes: 1, failures: 1, totalMs: 240, avgMs: 120, successRate: 50 }
    },
    memory: {
      shared: [{ id: "m1", at: isoAgo(3600000), source: "002", content: "Daily brief: London session range", verified: false }],
      agent: {
        "001": [{ id: "am1", at: isoAgo(300000), content: "Hourly health check completed", source: "scheduler", verified: false }],
        "004": [{ id: "am2", at: isoAgo(600000), content: "Intrusion and alert check completed", source: "scheduler", verified: false }]
      }
    }
  };
  const eventTime = (e) => (e.fresh ? new Date(Date.now() - 12000).toISOString() : e.at);
  const schedulerView = () => ({
    running: state.scheduler.running,
    scheduledAgents: SCHEDULED_IDS.slice(),
    paused: state.scheduler.paused.slice(),
    inFlight: {},
    agents: {}
  });
  const connectionView = () => ROSTER.map((a) => ({
    id: a.id, name: a.name, role: a.role,
    connected: state.connected.has(a.id),
    connectedAt: state.connected.has(a.id) ? (state.connectedAt[a.id] || null) : null,
    toolCount: (TOOLS[a.id] || []).length,
    tools: (TOOLS[a.id] || []).map((t) => t.name),
    toolDetails: TOOLS[a.id] || []
  }));
  const jobsView = () => {
    const now = Date.now();
    const evs = state.events.map((e) => ({ ...e, at: eventTime(e) })).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return ROSTER.map((a) => {
      const ev = evs.find((e) => String(e.agent || "").toLowerCase() === a.id);
      let status = "idle";
      if (ev) {
        const age = now - Date.parse(ev.at);
        status = age < 60000 ? "running" : age < 86400000 ? "done" : "idle";
      }
      return {
        id: "job-" + a.id + "-" + a.role.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        agent: a.id, name: a.name, role: a.role, job: a.role, title: a.role,
        description: a.name + " · " + a.role, status,
        lastRun: ev ? ev.at : null,
        lastResult: ev ? ev.text : "No activity yet",
        durationMs: ev && Number.isFinite(ev.ms) ? ev.ms : null,
        lastMeasuredAt: ev ? ev.at : null,
        hasMeasuredActivity: !!ev,
        nextRun: a.schedule,
        source: "mock"
      };
    });
  };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let parsedBody = {};
      try { parsedBody = JSON.parse(body || "{}"); } catch (_) {}
      // Supabase sends CORS headers; the refresh call is cross-origin from the Command page.
      const cors = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
        "Access-Control-Allow-Methods": "POST, GET, OPTIONS"
      };
      if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
      const json = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json", ...cors }); res.end(JSON.stringify(obj)); };
      const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
      if (req.method === "GET" && req.url.startsWith("/api/")) {
        requests.push({ method: req.method, url: req.url, body: parsedBody, auth: req.headers.authorization || "", proof: req.headers["x-vertex-command"] || "", receivedAt: Date.now() });
      } else if (req.method === "POST" && req.url.startsWith("/api/")) {
        requests.push({ method: req.method, url: req.url, body: parsedBody, auth: req.headers.authorization || "", proof: req.headers["x-vertex-command"] || "", receivedAt: Date.now() });
      }
      if (req.url.startsWith("/auth/v1/user")) {
        if (!token || token === "fake.token.value") return json(401, { error: "invalid token" });
        return json(200, { id: "u-owner", email: OWNER_EMAIL });
      }
      if (req.url.startsWith("/auth/v1/token")) {
        if (parsedBody.refresh_token === "valid-refresh" || parsedBody.refresh_token === "rotated-refresh-token") {
          return json(200, { access_token: FRESH_JWT, refresh_token: "rotated-refresh-token", expires_in: 3600, token_type: "bearer", user: { id: "u-owner", email: OWNER_EMAIL } });
        }
        return json(400, { error: "invalid_grant", error_description: "Invalid Refresh Token" });
      }

      if (req.url === "/api/health") return json(200, { ok: true, provider: "mock-backend", accounts: true, credits: true, uptimeSec: 120, nodeVersion: "v22.0.0", commit: "abc1234" });
      if (req.url === "/api/maintenance") return json(200, { enabled: false, message: null });

      if (req.url === "/api/admin/users" && req.method === "GET") {
        if (!token) return json(401, { error: "Please log in." });
        apiAuths.push(token);
        return json(200, { users: state.users, source_visits: [] });
      }
      if (req.url === "/api/admin/users/ban" && req.method === "POST") {
        const u = state.users.find((x) => x.email === parsedBody.email);
        if (u) u.banned = !!parsedBody.banned;
        return json(200, { ok: true });
      }
      if (req.url === "/api/admin/broker-accounts") return json(200, { accounts: [{ user_id: "11111111-1111-1111-1111-111111111111", platform: "mt5", login: "12345", status: "active" }] });

      if (req.url === "/api/admin/stats") {
        return json(200, {
          totalUsers: 13, payingUsers: 1, totalRevenue: 25, scansToday: 4, loggedInToday: 1, loggedIn7d: 1, pendingCount: 1, pendingAmountUsd: 99, activeScannersToday: 1,
          scans7d: 12, scans14d: 42, activeScanners7d: 2, scansByDay: [{ day: "2026-12-26", scans: 8 }, { day: "2026-12-27", scans: 4 }],
          loggedInTodayUsers: [{ email: "alpha@example.test", lastSignInAt: "2026-12-27T08:00:00Z" }],
          pendingOrders: [{ id: "order-12345678", email: "alpha@example.test", bundle: "pro", scans: 50, amountUsd: 99, openedAt: "2026-12-27T09:00:00Z", ageMinutes: 12 }]
        });
      }
      if (req.url === "/api/admin/buyers") {
        return json(200, { buyers: [{ email: "alpha@example.test", full_name: "Alpha", bundle: "starter", scans: 10, amount_usd: 25, source: "manual", paid_at: "2026-12-20T10:00:00Z" }] });
      }
      if (req.url.startsWith("/api/admin/orders/") && req.url.endsWith("/mark-paid") && req.method === "POST") {
        const id = decodeURIComponent(req.url.split("/")[4] || "");
        state.orders = state.orders.filter((o) => o.id !== id);
        return json(200, { ok: true });
      }
      if (req.url === "/api/admin/orders" && req.method === "GET") return json(200, { orders: state.orders });

      if (req.url === "/api/admin/agent-roles") return json(200, { ok: true, agents: ROSTER, count: ROSTER.length, source: "mock" });
      if (req.url === "/api/admin/agent-jobs") {
        const jobs = jobsView();
        return json(200, { ok: true, count: jobs.length, jobs, source: "mock" });
      }
      if (req.url === "/api/admin/agent-events") {
        const events = state.events.map((e) => ({ ...e, at: eventTime(e) })).sort((a, b) => String(b.at).localeCompare(String(a.at)));
        return json(200, { ok: true, count: events.length, events });
      }
      if ((req.url === "/api/admin/engine/status" || req.url.startsWith("/api/admin/engine/status?")) && req.method === "GET") {
        return json(200, {
          ok: true,
          engine: {
            sharedMemory: state.memory.shared.length,
            taskQueue: state.tasks.queue.length,
            taskHistory: state.tasks.history.length,
            auditLog: state.audit.length,
            agentMemory: Object.keys(state.memory.agent).length,
            perfMetrics: Object.keys(state.perf).length
          },
          agents: connectionView(),
          perf: state.perf,
          scheduler: schedulerView(),
          delegations: state.delegations.slice(),
          source: "mock"
        });
      }
      if (req.url === "/api/admin/engine/tasks") return json(200, { ok: true, queue: state.tasks.queue, history: state.tasks.history });
      if (req.url === "/api/admin/engine/audit") return json(200, { ok: true, audit: state.audit });
      if (req.url.startsWith("/api/admin/engine/memory") && req.method === "GET") {
        const u = new URL(req.url, "http://127.0.0.1");
        const agentId = u.searchParams.get("agent") || "";
        return json(200, { ok: true, shared: state.memory.shared, agentMemory: agentId ? (state.memory.agent[agentId] || []) : null, source: "mock" });
      }
      if (req.url === "/api/admin/errors") return json(200, { ok: true, errors: [{ at: isoAgo(3 * 3600000), level: "error", source: "scanner", message: "Provider timeout" }] });

      if (req.url === "/api/admin/intrusions" && req.method === "GET") {
        return json(200, { ok: true, count: 1, autoKick: state.autoKick, bannedCount: state.bannedCount, intrusions: [{ id: "intr-1", at: "2026-12-27T06:00:00Z", user: "mallory", ip: "203.0.113.9", route: "/api/admin/users", reason: "Bad token", action: state.intrusionAction }] });
      }
      if (req.url === "/api/admin/intrusions/auto-kick" && req.method === "POST") {
        state.autoKick = parsedBody.enabled === true || parsedBody.enabled === "true";
        return json(200, { ok: true, autoKick: state.autoKick });
      }
      if (req.url === "/api/admin/intrusions/intr-1/kick" && req.method === "POST") {
        state.intrusionAction = "KICK";
        state.bannedCount = 1;
        return json(200, { ok: true, entry: { id: "intr-1" }, bannedCount: 1 });
      }

      if (req.url === "/api/admin/audit-log") return json(200, { items: [{ id: "aud-1", actor_email: "owner@example.test", action: "adjust_credits", detail: "alpha@example.test +10", created_at: "2026-12-27T08:00:00Z" }] });
      if (req.url === "/api/admin/q2") return json(200, { enabled: false, autoSendEnabled: false, retired: true });
      if (req.url === "/api/admin/q3") return json(200, { enabled: false, retired: false });
      if (req.url === "/api/admin/q4") return json(200, { providers: [
        { id: "gemini", name: "Gemini", env: "GEMINI_API_KEY", keyless: false, accountEnv: null, model: "gemini-2.0-flash", vision: true, docs: "", core: true, ready: true, last: null },
        { id: "groq", name: "Groq", env: "GROQ_API_KEY", keyless: false, accountEnv: null, model: "llama-3.3-70b", vision: false, docs: "", core: false, ready: false, last: null }
      ], ready: 1, total: 2 });
      if (req.url === "/api/admin/health") return json(200, { percent: 75, checks: [{ name: "Database", ok: true, detail: "Reachable" }, { name: "Payments", ok: false, detail: "Not configured" }] });
      if (req.url === "/api/admin/truth") return json(200, {
        at: "2026-12-27T10:00:00Z",
        money: { users: 13, payingUsers: 1, revenueUsd: 25, orders: 1, paidScansSold: 10, scansLast14Days: 42, pendingOrders: 1, topPairs: [] },
        ai: { gemini: true, groq: false, anthropic: false, opencodeGo: false, notrack: false },
        imageScan: true,
        limits: { freeScansPerUserPerDay: 5, scansPerNetworkPerHour: 30, scansPerNetworkPerDay: 100, burstPerMinute: 3 },
        note: "Live snapshot"
      });
      if (req.url === "/api/admin/briefing") return json(200, { text: "All systems nominal. 13 users.", source: "fallback" });
      if (req.url === "/api/admin/growth/funnel") return json(200, {
        ok: true, warnings: {},
        funnel: {
          at: "2026-12-27T08:00:00Z",
          clicks: { total: 320, last24h: 60, byPlatform: { tiktok: { total: 200, last24h: 50 }, instagram: { total: 100, last24h: 10 }, direct: { total: 20, last24h: 0 } } },
          platforms: [
            { platform: "tiktok", total: 200, last24h: 50 },
            { platform: "instagram", total: 100, last24h: 10 },
            { platform: "youtube", total: null, last24h: null },
            { platform: "facebook", total: null, last24h: null },
            { platform: "direct", total: 20, last24h: 0 }
          ],
          registrations: { total: 40, newToday: 1, new7d: 2 },
          scans: { windowScans: 4, activeUsers: 3, firstTimeUsers: 2, returningUsers: 1 },
          purchases: { payingUsers: 2, orders: 3, paidScans: 160, revenueUsd: 24.98 },
          payments: { pending: 2, pendingUsd: 13.98, failed: 1 },
          stages: [],
          conversions: [
            { from: "clicks", to: "registrations", fromLabel: "Link clicks", toLabel: "Registrations", pct: 12.5 },
            { from: "registrations", to: "firstScans", fromLabel: "Registrations", toLabel: "First scans (window)", pct: 5 },
            { from: "firstScans", to: "payingUsers", fromLabel: "First scans (window)", toLabel: "Paying users", pct: 100 }
          ],
          biggestDrop: { from: "registrations", to: "firstScans", fromLabel: "Registrations", toLabel: "First scans (window)", pct: 5 },
          unavailable: [], warnings: {}, notes: []
        }
      });
      if (req.url === "/api/growth/feed") return json(200, {
        ok: true, ready: true, runsToday: 1, maxRunsPerDay: 4, lastError: null,
        briefs: [{ id: 1, at: "2026-12-27T06:00:00Z", kind: "research", label: "Research brief", text: "London session range", sources: [{ title: "Example source", url: "https://example.test" }], searchQueries: ["x"], ungrounded: false }]
      });
      if (req.url === "/api/watch/feed") return json(200, {
        ok: true, enabled: true, marketOpen: false, intervalMinutes: 15, symbols: ["EURUSD"], timeframes: ["1h"],
        lastTickAt: "2026-12-27T07:00:00Z", nextTickAt: "2026-12-27T07:15:00Z", callsToday: 2, maxCallsPerDay: 200, ticks: 3, skipped: {}, lastError: null,
        alerts: [{ id: "w1", at: "2026-12-27T07:00:00Z", symbol: "EURUSD", timeframe: "1h", severity: "high", kind: "bias", title: "Bias flipped bullish", detail: "Structure changed" }],
        watching: 1
      });
      if (req.url === "/api/admin/agents/chat" && req.method === "POST") {
        return json(200, { reply: "Mock " + String(parsedBody.agent || "") + " reply: " + String(parsedBody.message || ""), agent: parsedBody.agent || "", source: "facts", note: null });
      }
      if (req.url === "/api/admin/credits/adjust" && req.method === "POST") return json(200, { ok: true, newBalance: 17 });

      // Agent Command Centre mock controls (mirror the real backend rules).
      if (req.url === "/api/admin/engine/delegate" && req.method === "POST") {
        const from = String(parsedBody.from || "");
        const to = String(parsedBody.to || "");
        const fromRole = ROSTER.find((r) => r.id === from);
        const taskIn = parsedBody.task || {};
        if (!fromRole || !ROSTER.some((r) => r.id === to)) return json(400, { error: "Unknown agent." });
        if (from === to) return json(400, { error: "Choose two different agents." });
        if (!fromRole.permissions.includes("read")) return json(400, { error: `Agent ${from} cannot delegate (no read permission)` });
        const title = String(taskIn.title || "").trim().slice(0, 200);
        if (!title) return json(400, { error: "Task title is required." });
        const at = new Date().toISOString();
        const task = {
          id: "t-" + (++state.seq), status: "assigned", assignedTo: to, createdBy: from, title,
          description: String(taskIn.description || "").slice(0, 1000),
          priority: ["low", "normal", "high"].includes(taskIn.priority) ? taskIn.priority : "normal",
          createdAt: at
        };
        state.tasks.queue.unshift(task);
        const audit = { id: "aud-" + state.seq, at, action: "delegation", actor: from, detail: `Delegated to ${to}: ${title}`, from, to, taskId: task.id, title };
        state.audit.unshift(audit);
        state.events.unshift({ at, agent: from, ok: true, text: `Delegated to ${to}: ${title}`, ms: null });
        state.delegations.unshift({ id: audit.id, at, from, to, taskId: task.id, title, status: "assigned" });
        return json(200, { ok: true, task, delegations: state.delegations });
      }
      if ((req.url === "/api/admin/engine/scheduler/start" || req.url === "/api/admin/engine/scheduler/stop") && req.method === "POST") {
        const running = req.url.endsWith("/start");
        state.scheduler.running = running;
        state.events.unshift({ at: new Date().toISOString(), agent: "system", ok: true, text: running ? "Agent scheduler started" : "Agent scheduler stopped", ms: null });
        return json(200, { ok: true, scheduler: schedulerView() });
      }
      const agentAction = req.url.match(/^\/api\/admin\/engine\/agents\/([^/]+)\/(run|start|stop|pause|resume)$/);
      if (agentAction && req.method === "POST") {
        const id = decodeURIComponent(agentAction[1]);
        const action = agentAction[2];
        const role = ROSTER.find((r) => r.id === id);
        if (!role) return json(404, { error: "Unknown agent." });
        if (action === "start") {
          if (!state.connected.has(id)) {
            state.connected.add(id);
            state.connectedAt[id] = new Date().toISOString();
            state.events.unshift({ at: state.connectedAt[id], agent: id, ok: true, text: "Agent started by owner", ms: null });
          }
          return json(200, { ok: true, agent: id, connected: true });
        }
        if (action === "stop") {
          state.connected.delete(id);
          state.events.unshift({ at: new Date().toISOString(), agent: id, ok: true, text: "Agent stopped by owner", ms: null });
          return json(200, { ok: true, agent: id, connected: false });
        }
        if (action === "pause" || action === "resume") {
          if (!SCHEDULED_IDS.includes(id)) return json(400, { error: `Agent ${id} is on-demand only — it has no schedule to pause.` });
          if (action === "pause") {
            if (!state.scheduler.paused.includes(id)) state.scheduler.paused.push(id);
          } else {
            state.scheduler.paused = state.scheduler.paused.filter((x) => x !== id);
          }
          state.events.unshift({ at: new Date().toISOString(), agent: id, ok: true, text: action === "pause" ? "Schedule paused by owner" : "Schedule resumed by owner", ms: null });
          return json(200, { ok: true, agent: id, paused: action === "pause" });
        }
        if (action === "run") {
          if (!state.connected.has(id)) return json(409, { error: `Agent ${id} is stopped. Start it before running a task.` });
          const texts = { "001": "Hourly health check: OK", "002": "Daily research brief: OK", "003": "Provider security check: OK", "004": "Intrusion and alert check: OK" };
          const text = texts[id] || "Sub-agent run: OK";
          const at = new Date().toISOString();
          state.events.unshift({ at, fresh: true, agent: id, ok: true, text, ms: 42 });
          if (!state.memory.agent[id]) state.memory.agent[id] = [];
          state.memory.agent[id].push({ id: "am-" + (++state.seq), at, content: text + " completed", source: "manual", verified: false });
          if (!state.perf[id]) state.perf[id] = { tasks: 0, successes: 0, failures: 0, totalMs: 0, avgMs: 0 };
          state.perf[id].tasks += 1;
          state.perf[id].successes += 1;
          state.perf[id].avgMs = 42;
          state.perf[id].successRate = Math.round((state.perf[id].successes / state.perf[id].tasks) * 100);
          // Small delay so the browser check can observe the true in-flight "Working" state.
          setTimeout(() => json(200, { ok: true, ms: 42, result: { ok: true }, agent: id }), 500);
          return;
        }
      }
      return json(404, { error: "mock: not found" });
    });
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => resolve({ server, apiAuths, requests }));
  });
}

(async () => {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const chrome = findChrome();
  if (!chrome) { console.log("SKIP: Chrome/Edge not found for browser check."); process.exit(0); }

  const mockPort = await freePort();
  const cmdPort = await freePort();
  const dbgPort = await freePort();
  const { server: mock, apiAuths, requests } = await startMock(mockPort);
  const cmd = spawn(process.execPath, ["command.js"], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      PORT: String(mockPort),
      COMMAND_PORT: String(cmdPort),
      ADMIN_ENTRY_KEY: ENTRY_KEY,
      ADMIN_EMAIL: OWNER_EMAIL,
      COMMAND_PROXY_SECRET: PROXY_SECRET,
      SUPABASE_URL: `http://127.0.0.1:${mockPort}`,
      SUPABASE_ANON_KEY: "test-anon-key"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let cmdLogs = "";
  cmd.stdout.on("data", (d) => (cmdLogs += d));
  cmd.stderr.on("data", (d) => (cmdLogs += d));
  const base = `http://127.0.0.1:${cmdPort}`;
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "vertex-cmd-chrome-"));
  let browser = null;
  let ws = null;
  try {
    if (!(await waitFor(`${base}/health`))) throw new Error("Command did not start: " + cmdLogs);
    browser = spawn(chrome, [
      "--headless=new", `--remote-debugging-port=${dbgPort}`, `--user-data-dir=${profileDir}`,
      "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--window-size=1280,900", "about:blank"
    ], { stdio: "ignore" });
    if (!(await waitFor(`http://127.0.0.1:${dbgPort}/json/version`))) throw new Error("Chrome DevTools did not start");
    const target = await (await fetch(`http://127.0.0.1:${dbgPort}/json/new?about:blank`, { method: "PUT" })).json();
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let id = 0;
    const pending = new Map();
    const pageErrors = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id); pending.delete(msg.id);
        msg.error ? p.rej(new Error(JSON.stringify(msg.error))) : p.res(msg.result);
        return;
      }
      if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params.exceptionDetails || {};
        pageErrors.push("exception: " + ((d.exception && d.exception.description) || d.text || "unknown"));
      }
      if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
        pageErrors.push("console.error: " + (msg.params.args || []).map((a) => a.value || a.description || "").join(" "));
      }
    };
    const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
    const evaluate = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error("evaluate failed: " + JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
      return r.result.value;
    };
    const go = async (url, waitMs) => { await send("Page.navigate", { url }); await sleep(waitMs || 3000); };
    const shot = async (name) => {
      const s = await send("Page.captureScreenshot", { format: "png" });
      const buf = Buffer.from(s.data, "base64");
      fs.writeFileSync(path.join(SHOTS_DIR, name), buf);
      return buf.length;
    };
    const waitEval = async (expr, timeoutMs = 6000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        try { if (await evaluate(expr)) return true; } catch (_) {}
        await sleep(150);
      }
      return false;
    };
    const textOf = async (sel) => evaluate(`(function(){ var e = document.querySelector(${JSON.stringify(sel)}); return e ? (e.innerText || e.textContent || "") : ""; })()`);
    const findReq = (method, url) => requests.filter((r) => r.method === method && r.url === url).pop();
    const proofOk = (r) => r && verifyProof(PROXY_SECRET, r.proof, { method: r.method, urlPath: r.url, authorization: r.auth, now: r.receivedAt });
    await send("Page.enable");
    await send("Runtime.enable");

    console.log("\n1. Door -> login page initialises Supabase from /config.js");
    await go(`${base}/${ENTRY_KEY}`, 5000);
    const path1 = await evaluate("location.pathname");
    check("door redirects through /command to /command/login", path1 === "/command/login", path1);
    const loginState = await evaluate(`(function(){ return {
      form: !!document.getElementById("login-form"),
      supabaseLib: typeof supabase !== "undefined",
      clientReady: (typeof supabaseClient !== "undefined") && !!supabaseClient,
      errorHidden: document.getElementById("login-error").hidden,
      errorText: document.getElementById("login-error").textContent,
      pinMention: /\\bpin\\b/i.test(document.body.innerText)
    }; })()`);
    check("login form is rendered", loginState.form === true);
    check("supabase-js library loaded", loginState.supabaseLib === true);
    check("Supabase client initialised (not 'Supabase not configured')", loginState.clientReady === true && loginState.errorHidden === true && !/not configured/i.test(loginState.errorText), JSON.stringify(loginState));
    check("login page has no PIN prompt", loginState.pinMention === false);
    const loginShot = await shot("command-login.png");
    check("login screenshot saved", loginShot > 5000, loginShot + " bytes");

    console.log("\n2. Fresh session -> overview + customers");
    await evaluate(`localStorage.setItem("vx_command_token", ${JSON.stringify(FRESH_JWT)}); localStorage.setItem("vx_command_refresh", "valid-refresh");`);
    await go(`${base}/command`, 3500);
    const overview = await evaluate(`({ path: location.pathname, users: (document.getElementById("m-users")||{}).textContent, usage: (document.getElementById("usage-summary")||{}).textContent || "" })`);
    check("overview stays on /command", overview.path === "/command" || overview.path === "/command/", overview.path);
    check("overview shows 13 users from /api/admin/stats", overview.users === "13", JSON.stringify(overview));
    await go(`${base}/command/customers`, 3500);
    const table = await evaluate(`(function(){
      var rows = Array.prototype.map.call(document.querySelectorAll("#customers tbody tr"), function(tr){
        return Array.prototype.map.call(tr.querySelectorAll("td"), function(td){ return td.textContent.trim(); });
      });
      return { path: location.pathname, rows: rows, text: (document.getElementById("customers")||{}).innerText || "" };
    })()`);
    check("customers page stays on /command/customers", table.path === "/command/customers", table.path);
    check("shows both users", table.rows.length === 2 && table.rows[0][1] === "alpha@example.test" && table.rows[1][1] === "beta@example.test", JSON.stringify(table.rows));
    check("known balance / combined scans / banned No", table.rows[0] && table.rows[0][2] === "7" && table.rows[0][3] === "5" && table.rows[0][4] === "No", JSON.stringify(table.rows[0]));
    check("unknown balance and scans show em dash, banned Yes", table.rows[1] && table.rows[1][2] === "—" && table.rows[1][3] === "—" && table.rows[1][4] === "Yes", JSON.stringify(table.rows[1]));
    check("no fake zero balance for unknown user", !/beta@example\.test\s*0/.test(table.text));
    const custShot = await shot("command-customers.png");
    check("customers screenshot saved", custShot > 5000, custShot + " bytes");
    check("API received the fresh token", apiAuths.includes(FRESH_JWT));

    console.log("\n3. Expired access token + valid refresh token -> auto-renew");
    await evaluate(`localStorage.setItem("vx_command_token", ${JSON.stringify(EXPIRED_JWT)}); localStorage.setItem("vx_command_refresh", "valid-refresh");`);
    await go(`${base}/command/customers`, 4000);
    const renewed = await evaluate(`(function(){
      return { path: location.pathname, token: localStorage.getItem("vx_command_token"), refresh: localStorage.getItem("vx_command_refresh"), rows: document.querySelectorAll("#customers tbody tr").length };
    })()`);
    check("stays on customers after renewal", renewed.path === "/command/customers", renewed.path);
    check("access token replaced by refreshed JWT", renewed.token === FRESH_JWT, String(renewed.token).slice(0, 24));
    check("refresh token rotated", renewed.refresh === "rotated-refresh-token", renewed.refresh);
    check("customers table still renders after renewal", renewed.rows === 2, "rows=" + renewed.rows);

    console.log("\n4. Expired access token + rejected refresh -> login");
    await evaluate(`localStorage.setItem("vx_command_token", ${JSON.stringify(EXPIRED_JWT)}); localStorage.setItem("vx_command_refresh", "bad-refresh");`);
    await go(`${base}/command/customers`, 4000);
    const kicked = await evaluate(`({ path: location.pathname, token: localStorage.getItem("vx_command_token"), refresh: localStorage.getItem("vx_command_refresh"), hasForm: !!document.getElementById("login-form") })`);
    check("redirected to /command/login", kicked.path === "/command/login" && kicked.hasForm === true, JSON.stringify(kicked));
    check("tokens cleared after rejected refresh", kicked.token === null && kicked.refresh === null, JSON.stringify(kicked));

    console.log("\n5. All 12 Command sections render real data");
    pageErrors.length = 0;
    await evaluate(`localStorage.setItem("vx_command_token", ${JSON.stringify(FRESH_JWT)}); localStorage.setItem("vx_command_refresh", "valid-refresh");`);

    // 5a. Overview
    await go(`${base}/command`, 2500);
    await waitEval(`(document.getElementById("cmd-conn")||{}).textContent && document.getElementById("cmd-conn").textContent.indexOf("Backend OK") >= 0`);
    const ov = await evaluate(`(function(){
      var t = function(id){ return (document.getElementById(id)||{}).innerText || ""; };
      return {
        conn: (document.getElementById("cmd-conn")||{}).textContent || "",
        scans: (document.getElementById("m-scans")||{}).textContent,
        users: (document.getElementById("m-users")||{}).textContent,
        revenue: (document.getElementById("m-revenue")||{}).textContent,
        checkouts: (document.getElementById("m-current-checkouts")||{}).textContent,
        agents: (document.getElementById("m-agents")||{}).textContent,
        pending: t("pending-list"),
        alerts: t("alerts"),
        activity: t("agent-activity"),
        usage: t("usage-summary")
      };
    })()`);
    check("overview topbar shows measured Backend OK", ov.conn.includes("Backend OK"), ov.conn);
    check("overview metrics: 4 scans today, 13 users, $25.00 revenue, 1 pending, 4/9 agents active", ov.scans === "4" && ov.users === "13" && ov.revenue === "$25.00" && ov.checkouts === "1" && ov.agents === "4/9", JSON.stringify(ov));
    check("overview pending list shows real open checkout", ov.pending.includes("alpha@example.test") && ov.pending.includes("$99.00") && ov.pending.includes("pro"), ov.pending);
    check("overview alerts show real error + intrusion", ov.alerts.includes("scanner: Provider timeout") && ov.alerts.includes("Intrusion: Bad token"), ov.alerts);
    check("overview agent activity shows real event", ov.activity.includes("Money check complete") && ov.activity.includes("001"), ov.activity);
    check("overview usage summary populated", ov.usage.includes("scans today"), ov.usage);
    const ovShot = await shot("command-overview.png");
    check("overview screenshot saved", ovShot > 5000, ovShot + " bytes");

    // 5b. Agent Command Centre (workforce) — topology, inspector, real controls
    await go(`${base}/command/workforce`, 2500);
    await waitEval(`document.querySelectorAll("#agent-grid .cmd-agent-node").length === 9 && ((document.getElementById("topology-counts")||{}).textContent || "").indexOf("live connections") >= 0`);
    await waitEval(`document.querySelectorAll("#agent-links line.cmd-link--connection").length === 5`);
    await evaluate(`window.confirm = function(){ return true; };`);
    const topoSnap = () => evaluate(`(function(){
      var t = function(id){ return (document.getElementById(id)||{}).innerText || ""; };
      var sel = document.querySelector("#agent-grid .cmd-agent-node.is-selected");
      return {
        cards: document.querySelectorAll("#agent-grid .cmd-agent-node").length,
        grid: t("agent-grid"),
        lines: Array.prototype.map.call(document.querySelectorAll("#agent-links line.cmd-link--connection"), function(l){ return l.getAttribute("data-to"); }).sort(),
        // grid text is used below to confirm node status labels come from measured state
        dels: Array.prototype.map.call(document.querySelectorAll("#agent-links path.cmd-link--delegation"), function(p){ return { from: p.getAttribute("data-from"), to: p.getAttribute("data-to"), status: p.getAttribute("data-status"), task: p.getAttribute("data-task-id") }; }),
        counts: t("topology-counts"),
        registered: (document.getElementById("w-registered")||{}).textContent,
        connected: (document.getElementById("w-connected")||{}).textContent,
        working: (document.getElementById("w-working")||{}).textContent,
        offline: (document.getElementById("w-offline")||{}).textContent,
        scheduler: t("brain-scheduler"),
        startDisabled: (document.getElementById("scheduler-start")||{}).disabled,
        stopDisabled: (document.getElementById("scheduler-stop")||{}).disabled,
        detail: t("detail-body"),
        tools: t("detail-tools"),
        memory: t("detail-memory"),
        alerts: t("agent-alerts"),
        delegations: t("delegation-list"),
        engine: t("engine-status"),
        agentEvents: t("agent-events"),
        tasks: t("task-queue"),
        audit: t("engine-audit"),
        selected: sel ? sel.getAttribute("data-agent") : null,
        runBtn: !!document.querySelector('#detail-body button[data-action="run"]'),
        startBtn: !!document.querySelector('#detail-body button[data-action="start"]'),
        stopBtn: !!document.querySelector('#detail-body button[data-action="stop"]'),
        pauseBtn: !!document.querySelector('#detail-body button[data-action="pause"]'),
        resumeBtn: !!document.querySelector('#detail-body button[data-action="resume"]'),
        fromOptions: document.querySelectorAll("#delegate-from option").length
      };
    })()`);
    const w0 = await topoSnap();
    check("workforce renders all 9 agents with consistent names", w0.cards === 9 && w0.grid.includes("001 Operator") && w0.grid.includes("002 Intel") && w0.grid.includes("004 Watchman") && w0.grid.includes("q2 Q2 Drafts") && w0.grid.includes("p1 P1 Digest") && w0.grid.includes("opencode OpenCode") && w0.grid.includes("support Support"), String(w0.cards));
    check("workforce uses per-agent avatar classes (opencode/support)", await evaluate(`!!document.querySelector(".cmd-agent-avatar--opencode") && !!document.querySelector(".cmd-agent-avatar--support")`) === true);
    check("topology counters are measured (9 registered, 5 connected, 0 running, 4 offline; 001 Active)", w0.registered === "9" && w0.connected === "5" && w0.working === "0" && w0.offline === "4" && w0.grid.includes("Active") && w0.grid.includes("event within 60s"), JSON.stringify({ r: w0.registered, c: w0.connected, w: w0.working, o: w0.offline }));
    check("connection lines exist only for connected agents (no delegations yet)", JSON.stringify(w0.lines) === JSON.stringify(["001", "002", "004", "q2", "support"]) && w0.dels.length === 0 && w0.counts.includes("5/9 live connections · 0 recorded delegations") && w0.counts.includes("appear only after"), JSON.stringify({ lines: w0.lines, dels: w0.dels, counts: w0.counts }));
    check("central brain shows real scheduler RUNNING state + button states", w0.scheduler.includes("Scheduler: RUNNING") && w0.startDisabled === true && w0.stopDisabled === false, w0.scheduler);
    check("inspector defaults to 001 with real job, tools, memory and events", w0.selected === "001" && w0.detail.includes("001 Operator") && w0.detail.includes("Connected: Yes") && w0.detail.includes("Measured: Yes") && w0.detail.includes("Money check complete") && w0.tools.includes("health_check") && w0.tools.includes("Measured /api/health snapshot") && w0.memory.includes("Hourly health check completed") && w0.detail.includes("Tasks: 3"), w0.detail.slice(0, 300));
    check("alerts panel lists real error, intrusion and failed task", w0.alerts.includes("ERROR · scanner") && w0.alerts.includes("Provider timeout") && w0.alerts.includes("ALERT · intrusion") && w0.alerts.includes("Bad token") && w0.alerts.includes("TASK FAILED · 004"), w0.alerts.slice(0, 400));
    check("engine panel + task queue + audit + events render real backend data", w0.engine.includes("Shared Memory: 1 entries") && w0.engine.includes("Task Queue: 1 pending") && w0.engine.includes("Task History: 2 completed/failed") && w0.engine.includes("Scheduler: running") && w0.tasks.includes("Research GBP") && w0.tasks.includes("assigned") && w0.tasks.includes("Money check") && w0.tasks.includes("failed") && w0.audit.includes("task_created") && w0.audit.includes("task_failed") && w0.agentEvents.includes("Money check complete"), JSON.stringify({ engine: w0.engine.slice(0, 200), tasks: w0.tasks.slice(0, 200) }));
    check("delegation source list only offers agents with read permission (001, 002)", w0.fromOptions === 2, String(w0.fromOptions));

    // Inspect 004
    await evaluate(`document.querySelector('#agent-grid .cmd-agent-node[data-agent="004"]').click()`);
    const w004loaded = await waitEval(`((document.getElementById("detail-body")||{}).innerText || "").indexOf("004 Watchman") >= 0 && ((document.getElementById("detail-body")||{}).innerText || "").indexOf("Watches intrusions") >= 0 && ((document.getElementById("detail-memory")||{}).innerText || "").indexOf("Intrusion and alert check completed") >= 0`);
    const w004 = await topoSnap();
    check("selecting 004 shows charter, tools, performance, memory", w004loaded && w004.selected === "004" && w004.detail.includes("intrusion_check") && w004.detail.includes("alert_summary") && w004.detail.includes("Tasks: 2") && w004.detail.includes("Failed: 1") && w004.detail.includes("Feed scan complete") && w004.pauseBtn === true, w004.detail.slice(0, 260));

    // Stop 004 -> connector line removed
    await evaluate(`document.querySelector('#detail-body button[data-action="stop"]').click()`);
    const stopOk = await waitEval(`((document.getElementById("detail-body")||{}).innerText || "").indexOf("Agent 004 stopped.") >= 0 && document.querySelectorAll('#agent-links line.cmd-link--connection').length === 4`);
    const stopReq = findReq("POST", "/api/admin/engine/agents/004/stop");
    const wStop = await topoSnap();
    check("Stop agent posts with proof and removes only that connection line", stopOk && stopReq && proofOk(stopReq) && !wStop.lines.includes("004") && wStop.lines.length === 4 && wStop.connected === "4" && wStop.offline === "5", JSON.stringify({ stopOk, lines: wStop.lines }));
    check("stopped agent shows Offline with Start only (no Run/Stop)", wStop.detail.includes("Offline") && wStop.startBtn === true && wStop.runBtn === false && wStop.stopBtn === false);

    // Start 004 -> line returns
    await evaluate(`document.querySelector('#detail-body button[data-action="start"]').click()`);
    const startOk = await waitEval(`((document.getElementById("detail-body")||{}).innerText || "").indexOf("Agent 004 started.") >= 0 && document.querySelectorAll('#agent-links line.cmd-link--connection').length === 5`);
    const startReq = findReq("POST", "/api/admin/engine/agents/004/start");
    const wStart = await topoSnap();
    check("Start agent posts with proof and restores the connection line", startOk && startReq && proofOk(startReq) && wStart.lines.includes("004") && wStart.dels.length === 0, JSON.stringify({ startOk, lines: wStart.lines }));

    // Delegate 001 -> 004 -> real delegation edge appears
    await evaluate(`(function(){
      var from = document.getElementById("delegate-from"); from.value = "001"; from.dispatchEvent(new Event("change"));
      document.getElementById("delegate-to").value = "004";
      document.getElementById("delegate-title").value = "Review watcher alerts";
      document.getElementById("delegate-desc").value = "Check EURUSD alert feed";
      document.getElementById("delegate-priority").value = "high";
      document.getElementById("delegate-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      return true;
    })()`);
    const delegateOk = await waitEval(`((document.getElementById("delegation-list")||{}).innerText || "").indexOf("Review watcher alerts") >= 0 && document.querySelectorAll('#agent-links path.cmd-link--delegation').length === 1`);
    const delegateReq = findReq("POST", "/api/admin/engine/delegate");
    const wDel = await topoSnap();
    check("Delegate posts from/to/task with proof", delegateOk && delegateReq && delegateReq.body.from === "001" && delegateReq.body.to === "004" && delegateReq.body.task && delegateReq.body.task.title === "Review watcher alerts" && delegateReq.body.task.priority === "high" && proofOk(delegateReq), JSON.stringify(delegateReq && delegateReq.body));
    check("delegation edge appears only after the recorded handoff (from 001 to 004, task id, status)", wDel.dels.length === 1 && wDel.dels[0].from === "001" && wDel.dels[0].to === "004" && wDel.dels[0].status === "assigned" && !!wDel.dels[0].task && wDel.counts.includes("5/9 live connections · 1 recorded delegation"), JSON.stringify(wDel.dels));
    check("delegation list, tasks, audit and events record the real handoff", wDel.delegations.includes("001 → 004") && wDel.delegations.includes("assigned") && wDel.tasks.includes("Review watcher alerts") && wDel.audit.includes("delegation") && wDel.audit.includes("Delegated to 004") && wDel.agentEvents.includes("Delegated to 004: Review watcher alerts") && wDel.engine.includes("Task Queue: 2 pending") && wDel.detail.includes("Task delegated from 001 to 004: Review watcher alerts"), JSON.stringify({ dl: wDel.delegations.slice(0, 120), audit: wDel.audit.slice(0, 160) }));

    // Run 001 now
    await evaluate(`document.querySelector('#agent-grid .cmd-agent-node[data-agent="001"]').click()`);
    const sel001 = await waitEval(`((document.getElementById("detail-body")||{}).innerText || "").indexOf("001 Operator") >= 0 && !!document.querySelector('#detail-body button[data-action="run"]')`);
    await evaluate(`document.querySelector('#detail-body button[data-action="run"]').click()`);
    // While the run request is in flight the agent is genuinely Working (run in progress).
    const workingSeen = await waitEval(`((document.getElementById("agent-grid")||{}).innerText || "").indexOf("run in progress") >= 0 && (document.getElementById("w-working")||{}).textContent === "1" && ((document.getElementById("detail-body")||{}).innerText || "").indexOf("Running…") >= 0`, 3000);
    const runOk = await waitEval(`((document.getElementById("detail-body")||{}).innerText || "").indexOf("Run complete for 001 in 42ms") >= 0 && ((document.getElementById("detail-body")||{}).innerText || "").indexOf("Hourly health check: OK") >= 0 && (document.getElementById("w-working")||{}).textContent === "0"`);
    const runReq = findReq("POST", "/api/admin/engine/agents/001/run");
    const wRun = await topoSnap();
    check("Run now shows Working while in flight, then posts with proof, records event + memory", sel001 && workingSeen && runOk && runReq && proofOk(runReq) && wRun.working === "0" && wRun.detail.includes("Hourly health check: OK") && wRun.memory.includes("Hourly health check: OK completed") && wRun.detail.includes("Tasks: 4") && wRun.grid.includes("event within 60s") && wRun.agentEvents.includes("Hourly health check: OK"), JSON.stringify({ sel001, workingSeen, runOk, working: wRun.working }));
    const wfShot = await shot("command-workforce.png");
    check("workforce screenshot saved", wfShot > 5000, wfShot + " bytes");

    // Pause / resume 001 schedule
    await evaluate(`document.querySelector('#detail-body button[data-action="pause"]').click()`);
    const pauseOk = await waitEval(`((document.getElementById("detail-body")||{}).innerText || "").indexOf("Schedule paused for 001.") >= 0 && ((document.getElementById("brain-scheduler")||{}).innerText || "").indexOf("paused 001") >= 0 && !!document.querySelector('#detail-body button[data-action="resume"]')`);
    const pauseReq = findReq("POST", "/api/admin/engine/agents/001/pause");
    await evaluate(`document.querySelector('#detail-body button[data-action="resume"]').click()`);
    const resumeOk = await waitEval(`((document.getElementById("detail-body")||{}).innerText || "").indexOf("Schedule resumed for 001.") >= 0 && ((document.getElementById("brain-scheduler")||{}).innerText || "").indexOf("paused 001") < 0 && !!document.querySelector('#detail-body button[data-action="pause"]')`);
    const resumeReq = findReq("POST", "/api/admin/engine/agents/001/resume");
    check("Pause/Resume schedule post with proof and update the brain status", pauseOk && resumeOk && pauseReq && resumeReq && proofOk(pauseReq) && proofOk(resumeReq), JSON.stringify({ pauseOk, resumeOk }));

    // Scheduler stop / start
    await evaluate(`document.getElementById("scheduler-stop").click()`);
    const schedStopOk = await waitEval(`((document.getElementById("brain-scheduler")||{}).innerText || "").indexOf("STOPPED") >= 0 && document.getElementById("scheduler-start").disabled === false && document.getElementById("scheduler-stop").disabled === true`);
    const schedStopReq = findReq("POST", "/api/admin/engine/scheduler/stop");
    await evaluate(`document.getElementById("scheduler-start").click()`);
    const schedStartOk = await waitEval(`((document.getElementById("brain-scheduler")||{}).innerText || "").indexOf("RUNNING") >= 0 && document.getElementById("scheduler-start").disabled === true && document.getElementById("scheduler-stop").disabled === false`);
    const schedStartReq = findReq("POST", "/api/admin/engine/scheduler/start");
    check("Scheduler Stop/Start post with proof and reflect real state", schedStopOk && schedStartOk && schedStopReq && schedStartReq && proofOk(schedStopReq) && proofOk(schedStartReq), JSON.stringify({ schedStopOk, schedStartOk }));

    // Stop every connected agent -> zero connection lines
    const remainingConnected = ["001", "002", "004", "q2", "support"];
    let stopAllOk = true;
    for (let i = 0; i < remainingConnected.length; i++) {
      const id = remainingConnected[i];
      await evaluate(`document.querySelector('#agent-grid .cmd-agent-node[data-agent="${id}"]').click()`);
      const hasStop = await waitEval(`!!document.querySelector('#detail-body button[data-action="stop"]') && ((document.getElementById("detail-body")||{}).innerText || "").indexOf("${id} ") >= 0`);
      if (!hasStop) { stopAllOk = false; break; }
      await evaluate(`document.querySelector('#detail-body button[data-action="stop"]').click()`);
      const expectLines = remainingConnected.length - 1 - i;
      const stopped = await waitEval(`document.querySelectorAll('#agent-links line.cmd-link--connection').length === ${expectLines}`);
      if (!stopped) { stopAllOk = false; break; }
    }
    const wEmpty = await topoSnap();
    check("stopping every agent removes every connection line (no decorative edges)", stopAllOk && wEmpty.connected === "0" && wEmpty.offline === "9" && wEmpty.lines.length === 0 && wEmpty.counts.includes("0/9 live connections"), JSON.stringify({ stopAllOk, lines: wEmpty.lines, connected: wEmpty.connected, offline: wEmpty.offline }));
    check("with all agents stopped the inspector only offers Start (no Run) while the recorded delegation stays", wEmpty.startBtn === true && wEmpty.runBtn === false && wEmpty.detail.includes("Offline") && wEmpty.dels.length === 1, JSON.stringify({ startBtn: wEmpty.startBtn, runBtn: wEmpty.runBtn, dels: wEmpty.dels.length }));

    // 5c. Brain (9 agents + chat)
    await go(`${base}/command/brain`, 2500);
    await waitEval(`document.querySelectorAll("#agent-selector button[data-agent]").length === 9`);
    const brain = await evaluate(`(function(){
      var btns = Array.prototype.map.call(document.querySelectorAll("#agent-selector button[data-agent]"), function(b){ return b.getAttribute("data-agent") + ":" + b.textContent.trim(); });
      return { count: btns.length, btns: btns, log: (document.getElementById("chat-log")||{}).innerText || "" };
    })()`);
    check("brain selector lists all 9 agents from agent-roles", brain.count === 9 && brain.btns.some((b) => b.startsWith("001:")) && brain.btns.some((b) => b.startsWith("002:")) && brain.btns.some((b) => b.startsWith("opencode:")) && brain.btns.some((b) => b.startsWith("support:")), JSON.stringify(brain.btns));
    await evaluate(`(function(){ var b = document.querySelector('#agent-selector button[data-agent="002"]'); if (b) b.click(); var i = document.getElementById("chat-input"); i.value = "hello"; var btn = Array.prototype.find.call(document.querySelectorAll("button"), function(x){ return x.textContent.trim() === "Send"; }); if (btn) btn.click(); return true; })()`);
    const chatOk = await waitEval(`((document.getElementById("chat-log")||{}).innerText || "").indexOf("Mock 002 reply: hello") >= 0`);
    const chatReq = findReq("POST", "/api/admin/agents/chat");
    check("brain chat posts to /api/admin/agents/chat and renders reply", chatOk === true && chatReq && chatReq.body.agent === "002" && chatReq.body.message === "hello" && proofOk(chatReq), JSON.stringify(chatReq && chatReq.body));
    const brainShot = await shot("command-brain.png");
    check("brain screenshot saved", brainShot > 5000, brainShot + " bytes");

    // 5d. Tasks
    await go(`${base}/command/tasks`, 2500);
    await waitEval(`document.querySelectorAll("#tasks tbody tr").length >= 2`);
    const tasks = await evaluate(`(function(){ return { rows: document.querySelectorAll("#tasks tbody tr").length, text: (document.getElementById("tasks")||{}).innerText || "" }; })()`);
    check("tasks page renders event-derived task rows", tasks.rows >= 2 && tasks.text.includes("Money check complete") && tasks.text.includes("Done") && tasks.text.includes("001"), JSON.stringify(tasks));

    // 5e. Finance
    await go(`${base}/command/finance`, 2500);
    await waitEval(`((document.getElementById("balances")||{}).innerText || "").indexOf("alpha@example.test") >= 0`);
    const fin = await evaluate(`(function(){
      var t = function(id){ return (document.getElementById(id)||{}).innerText || ""; };
      return {
        revenue: (document.getElementById("f-revenue")||{}).textContent,
        paying: (document.getElementById("f-paying")||{}).textContent,
        pending: (document.getElementById("f-pending")||{}).textContent,
        pendingValue: (document.getElementById("f-pending-value")||{}).textContent,
        paid: t("paid-orders"),
        pendingOrders: t("pending-orders"),
        balances: t("balances")
      };
    })()`);
    check("finance metrics use real stats (revenue $25, 1 paying, 1 pending, $99)", fin.revenue === "$25.00" && fin.paying === "1" && fin.pending === "1" && fin.pendingValue === "$99.00", JSON.stringify(fin));
    check("finance paid orders come from buyers (not pending orders)", fin.paid.includes("alpha@example.test") && fin.paid.includes("starter") && fin.paid.includes("$25.00") && fin.paid.includes("manual"), fin.paid);
    check("finance pending orders table renders pending checkout", fin.pendingOrders.includes("alpha@example.test") && fin.pendingOrders.includes("pro") && fin.pendingOrders.includes("$99.00"), fin.pendingOrders);
    check("finance balances show real pair/image scans and em dash for unknown", fin.balances.includes("alpha@example.test") && fin.balances.includes("Alpha") && fin.balances.includes("5") && fin.balances.includes("Beta") && fin.balances.includes("—"), fin.balances);
    const finShot = await shot("command-finance.png");
    check("finance screenshot saved", finShot > 5000, finShot + " bytes");

    // 5f. Growth
    await go(`${base}/command/growth`, 3000);
    await waitEval(`((document.getElementById("growth-feed")||{}).innerText || "").indexOf("Research brief") >= 0`);
    const growth = await evaluate(`(function(){
      var t = function(id){ return (document.getElementById(id)||{}).innerText || ""; };
      return { brief: t("brief"), feed: t("growth-feed"), watcher: t("watcher-feed"), funnel: t("funnel") };
    })()`);
    check("growth briefing shows real text + source label", growth.brief.includes("All systems nominal. 13 users.") && growth.brief.includes("fallback"), growth.brief);
    check("growth funnel renders stages, conversions, platforms and biggest drop", growth.funnel.includes("Link clicks") && growth.funnel.includes("320") && growth.funnel.includes("Registrations") && growth.funnel.includes("40") && growth.funnel.includes("First scans") && growth.funnel.includes("Paying users") && growth.funnel.includes("12.5%") && growth.funnel.includes("Biggest drop-off") && growth.funnel.includes("tiktok") && growth.funnel.includes("200"), growth.funnel.slice(0, 400));
    const growthShot = await shot("command-growth.png");
    check("growth screenshot saved", growthShot > 5000, growthShot + " bytes");
    check("growth feed is structured (label, text, sources, run counters)", growth.feed.includes("Research brief") && growth.feed.includes("London session range") && growth.feed.includes("Runs today: 1 / 4") && growth.feed.includes("Example source"), growth.feed);
    check("growth watcher status + alerts render real fields", growth.watcher.includes("enabled") && growth.watcher.includes("closed") && growth.watcher.includes("1 symbols") && growth.watcher.includes("EURUSD") && growth.watcher.includes("Bias flipped bullish") && growth.watcher.includes("high"), growth.watcher);

    // 5g. Health
    await go(`${base}/command/health`, 3000);
    await waitEval(`((document.getElementById("providers")||{}).innerText || "").indexOf("gemini") >= 0`);
    const health = await evaluate(`(function(){
      var t = function(id){ return (document.getElementById(id)||{}).innerText || ""; };
      return {
        status: (document.getElementById("h-status")||{}).textContent,
        node: (document.getElementById("h-node")||{}).textContent,
        commit: (document.getElementById("h-commit")||{}).textContent,
        adminHealth: t("admin-health"),
        providers: t("providers"),
        conn: (document.getElementById("cmd-conn")||{}).textContent || ""
      };
    })()`);
    check("health top metrics show backend status/node/commit", health.status === "OK" && health.node === "v22.0.0" && health.commit === "abc1234", JSON.stringify(health));
    check("health admin checks render as PASS/FAIL rows, not raw JSON", health.adminHealth.includes("75%") && health.adminHealth.includes("1 / 2") && health.adminHealth.includes("Database") && health.adminHealth.includes("PASS") && health.adminHealth.includes("Payments") && health.adminHealth.includes("FAIL") && !health.adminHealth.includes('"percent"'), health.adminHealth);
    check("health providers show truth ai keys, money, limits", health.providers.includes("gemini: key set") && health.providers.includes("groq: not set") && health.providers.includes("Image scan: key set") && health.providers.includes("Revenue: $25.00") && health.providers.includes("Free scans/user/day: 5") && health.providers.includes("Live snapshot"), health.providers);
    check("health topbar shows measured Backend OK", health.conn.includes("Backend OK"), health.conn);

    // 5h. Security (toggle + kick)
    await go(`${base}/command/security`, 2500);
    await waitEval(`!!document.getElementById("autokick-toggle") && !!document.querySelector('button[data-kick="intr-1"]')`);
    const secBefore = await evaluate(`(function(){
      var t = function(id){ return (document.getElementById(id)||{}).innerText || ""; };
      return { intrusions: t("intrusions"), errors: t("errors"), auto: t("autokick") };
    })()`);
    check("security intrusion feed renders real entry + Kick button", secBefore.intrusions.includes("mallory") && secBefore.intrusions.includes("203.0.113.9") && secBefore.intrusions.includes("Bad token") && secBefore.intrusions.includes("Kick"), secBefore.intrusions);
    check("security error feed renders real error", secBefore.errors.includes("scanner") && secBefore.errors.includes("Provider timeout"), secBefore.errors);
    check("security auto-kick panel shows real OFF state", secBefore.auto.includes("Auto-kick: OFF") && secBefore.auto.includes("Turn Auto-Kick ON"), secBefore.auto);
    await evaluate(`window.confirm = function(){ return true; };`);
    await evaluate(`document.getElementById("autokick-toggle").click()`);
    const autoOn = await waitEval(`((document.getElementById("autokick")||{}).innerText || "").indexOf("Auto-kick: ON") >= 0`);
    const autoReq = findReq("POST", "/api/admin/intrusions/auto-kick");
    check("security Auto-Kick toggle calls backend with enabled:true + proof", autoOn === true && autoReq && autoReq.body.enabled === true && proofOk(autoReq), JSON.stringify(autoReq && autoReq.body));
    await waitEval(`!!document.querySelector('button[data-kick="intr-1"]')`);
    await evaluate(`document.querySelector('button[data-kick="intr-1"]').click()`);
    const kickedOk = await waitEval(`((document.getElementById("intrusions")||{}).innerText || "").indexOf("Banned") >= 0`);
    const kickReq = findReq("POST", "/api/admin/intrusions/intr-1/kick");
    check("security Kick button bans the entry + sends proof", kickedOk === true && kickReq && proofOk(kickReq), kickReq && kickReq.url);

    // 5i. Approvals (credit adjust + mark paid)
    await go(`${base}/command/approvals`, 2500);
    await waitEval(`!!document.querySelector('button[data-paid="order-12345678"]')`);
    const apprBefore = await textOf("#pending-orders");
    check("approvals lists pending order (no status column filter bug)", apprBefore.includes("alpha@example.test") && apprBefore.includes("pro") && apprBefore.includes("$99.00") && apprBefore.includes("Mark Paid"), apprBefore);
    await evaluate(`window.confirm = function(){ return true; };`);
    await evaluate(`(function(){
      document.getElementById("credit-email").value = "alpha@example.test";
      document.getElementById("credit-delta").value = "10";
      document.getElementById("credit-reason").value = "Goodwill";
      document.getElementById("credit-submit").click();
      return true;
    })()`);
    const creditOk = await waitEval(`((document.getElementById("credit-msg")||{}).innerText || "").indexOf("New balance: 17") >= 0`);
    const creditReq = findReq("POST", "/api/admin/credits/adjust");
    check("approvals credit adjustment calls backend + shows new balance", creditOk === true && creditReq && creditReq.body.email === "alpha@example.test" && creditReq.body.delta === 10 && creditReq.body.reason === "Goodwill" && proofOk(creditReq), JSON.stringify(creditReq && creditReq.body));
    await evaluate(`document.querySelector('button[data-paid="order-12345678"]').click()`);
    const paidOk = await waitEval(`((document.getElementById("pending-orders")||{}).innerText || "").indexOf("No pending orders") >= 0`);
    const paidReq = findReq("POST", "/api/admin/orders/order-12345678/mark-paid");
    check("approvals Mark Paid calls backend with proof and refreshes list", paidOk === true && paidReq && proofOk(paidReq), paidReq && paidReq.url);

    // 5j. Audit
    await go(`${base}/command/audit`, 2500);
    await waitEval(`document.querySelectorAll("#audit tbody tr").length >= 1`);
    const audit = await evaluate(`(function(){ return { rows: document.querySelectorAll("#audit tbody tr").length, text: (document.getElementById("audit")||{}).innerText || "" }; })()`);
    check("audit page reads data.items with actor/action/detail", audit.rows >= 1 && audit.text.includes("owner@example.test") && audit.text.includes("adjust_credits") && audit.text.includes("alpha@example.test +10") && !audit.text.includes("No audit entries"), JSON.stringify(audit));

    // 5k. Customers (extra columns + ban/unban)
    await go(`${base}/command/customers`, 2500);
    await waitEval(`document.querySelectorAll("#customers tbody tr").length === 2`);
    const cust2 = await evaluate(`(function(){
      var rows = Array.prototype.map.call(document.querySelectorAll("#customers tbody tr"), function(tr){
        return Array.prototype.map.call(tr.querySelectorAll("td"), function(td){ return td.textContent.trim(); });
      });
      return { rows: rows, brokers: (document.getElementById("brokers")||{}).innerText || "" };
    })()`);
    check("customers table adds name/pair/image/paid columns after first five", cust2.rows[0] && cust2.rows[0][5] === "Alpha" && cust2.rows[0][6] === "2" && cust2.rows[0][7] === "3" && cust2.rows[0][8] === "0", JSON.stringify(cust2.rows[0]));
    check("customers broker accounts render real rows", cust2.brokers.includes("mt5") && cust2.brokers.includes("12345") && cust2.brokers.includes("active"), cust2.brokers);
    await evaluate(`window.confirm = function(){ return true; }; window.prompt = function(){ return "test reason"; };`);
    await evaluate(`document.querySelector('button[data-ban="alpha@example.test"]').click()`);
    const banOk = await waitEval(`((document.querySelector('button[data-ban="alpha@example.test"]')||{}).textContent || "").trim() === "Unban"`);
    const banReq = findReq("POST", "/api/admin/users/ban");
    check("customers Ban calls backend with reason + proof and refreshes row", banOk === true && banReq && banReq.body.email === "alpha@example.test" && banReq.body.banned === true && banReq.body.reason === "test reason" && proofOk(banReq), JSON.stringify(banReq && banReq.body));

    // 5l. Settings
    await go(`${base}/command/settings`, 3000);
    await waitEval(`((document.getElementById("agent-config")||{}).innerText || "").indexOf("Registered agents: 9") >= 0`);
    const settings = await evaluate(`(function(){
      var t = function(id){ return (document.getElementById(id)||{}).innerText || ""; };
      return { flags: t("flags"), q4: t("q4"), env: t("env"), agents: t("agent-config") };
    })()`);
    check("settings flags show Q2 retired, Q3 real state, maintenance real state", settings.flags.includes("Q2 Autopilot: Retired") && settings.flags.includes("Q2 Auto-send: Retired") && settings.flags.includes("Q3 Insight: OFF") && settings.flags.includes("Maintenance mode: OFF") && !settings.flags.includes("Q3 Insight: ON"), settings.flags);
    check("settings Q4 renders provider readiness (1 / 2)", settings.q4.includes("Ready: 1 / 2") && settings.q4.includes("Gemini") && settings.q4.includes("Ready") && settings.q4.includes("Groq") && settings.q4.includes("Not configured"), settings.q4);
    check("settings environment status shows health fields", settings.env.includes("OK") && settings.env.includes("v22.0.0") && settings.env.includes("abc1234") && settings.env.includes("2m"), settings.env);
    check("settings agent config lists all 9 agents", settings.agents.includes("Registered agents: 9") && settings.agents.includes("001") && settings.agents.includes("004") && settings.agents.includes("q2") && settings.agents.includes("opencode") && settings.agents.includes("support"), settings.agents);
    const setShot = await shot("command-settings.png");
    check("settings screenshot saved", setShot > 5000, setShot + " bytes");

    console.log("\n6. Every proxied API call was signed with a valid owner proof");
    const apiReqs = requests.filter((r) => r.url.startsWith("/api/"));
    const unsigned = apiReqs.filter((r) => !r.proof);
    const badProofs = apiReqs.filter((r) => !proofOk(r));
    check("proxied /api calls recorded (" + apiReqs.length + ")", apiReqs.length >= 40, "count=" + apiReqs.length);
    check("every proxied call carries X-Vertex-Command", unsigned.length === 0, unsigned.map((r) => r.method + " " + r.url).slice(0, 5).join(", "));
    check("every proof verifies for its method + URL + owner token", badProofs.length === 0, badProofs.map((r) => r.method + " " + r.url).slice(0, 5).join(", "));
    check("no page content contains a load error", pageErrors.length === 0, pageErrors.slice(0, 5).join(" | "));
  } catch (err) {
    fail++;
    console.error("Unexpected error:", err && err.message || err);
  } finally {
    try { if (ws) ws.close(); } catch (_) {}
    try { if (browser) browser.kill(); } catch (_) {}
    try { cmd.kill(); } catch (_) {}
    try { mock.close(); } catch (_) {}
    await sleep(500);
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(`\n${pass}/${pass + fail} passed`);
  process.exit(fail ? 1 : 0);
})();
