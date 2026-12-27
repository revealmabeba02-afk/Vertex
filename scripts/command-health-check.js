// Vertex Command — local integration check (no production, no deploy).
//
// Spawns a tiny mock Supabase/backend server and the real server/command.js
// with the same PORT/COMMAND_PORT layout as server/.env (PORT belongs to the
// backend), then verifies:
//   1. Command serves /config.js for the login page.
//   2. Command listens on COMMAND_PORT locally (does not steal backend PORT)
//      and proxies to the backend PORT by default.
//   3. Every /command page, static asset and API route requires a correctly
//      signed entry cookie; forged cookies and direct /command links 404.
//   4. API proxy enforces Supabase owner auth (no token / fake token / wrong
//      owner email) and forwards a valid owner token.
//
// Run: node scripts/command-health-check.js

const http = require("http");
const net = require("net");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "..");
const SERVER_DIR = path.join(ROOT, "server");
const ENTRY_KEY = "test-entry-key-7f3c9a2e5b";
const OWNER_EMAIL = "owner@example.test";
const PROXY_SECRET = "test-command-proxy-secret-0123456789";
const { verify: verifyProof } = require("../server/commandProof");

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? " :: " + detail : "")); }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url);
      if (r.status) return true;
    } catch (_) {}
    await sleep(250);
  }
  return false;
}

const USERS = [
  { id: "11111111-1111-1111-1111-111111111111", email: "alpha@example.test", full_name: "Alpha", created_at: "2026-12-01T00:00:00Z", last_sign_in_at: "2026-12-26T10:00:00Z", banned: false, balance: 7, pair_scans: 2, image_scans: 3, paid_usd: 0, paid_scans: 0 },
  { id: "22222222-2222-2222-2222-222222222222", email: "beta@example.test", full_name: "Beta", created_at: "2026-12-02T00:00:00Z", last_sign_in_at: null, banned: true, balance: null, pair_scans: null, image_scans: null, paid_usd: 0, paid_scans: 0 }
];

function startMockServer(port) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || "", proof: req.headers["x-vertex-command"] || "" });
      const json = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
      const auth = req.headers.authorization || "";
      const token = auth.replace(/^Bearer\s+/i, "");

      if (req.url.startsWith("/auth/v1/user")) {
        if (!token || token === "fake.token.value" || token === "expired.token.value") return json(401, { error: "invalid token" });
        if (token === "other-owner-token") return json(200, { id: "u-other", email: "someone@other.test" });
        return json(200, { id: "u-owner", email: OWNER_EMAIL });
      }
      if (req.url.startsWith("/auth/v1/token")) {
        let parsed = {};
        try { parsed = JSON.parse(body || "{}"); } catch (_) {}
        if (parsed.refresh_token === "valid-refresh") {
          return json(200, { access_token: "fresh-access-token", refresh_token: "rotated-refresh-token" });
        }
        return json(400, { error: "invalid_grant", error_description: "Invalid Refresh Token" });
      }
      if (req.url === "/api/admin/users") {
        if (!token) return json(401, { error: "Please log in." });
        return json(200, { users: USERS, source_visits: [] });
      }
      if (req.url === "/api/admin/broker-accounts") return json(200, { accounts: [] });
      if (req.url === "/api/health") return json(200, { ok: true, provider: "mock-backend", accounts: true, credits: true, uptimeSec: 120 });
      if (req.url.startsWith("/api/admin/stats")) {
        return json(200, {
          totalUsers: 13, payingUsers: 0, totalRevenue: 0, scansToday: 0, loggedInToday: 0, pendingCount: 0, activeScannersToday: 0,
          scans7d: 0, scans14d: 0, activeScanners7d: 0, scansByDay: [], dailyLogins: [], recentLogins: [], pending: []
        });
      }
      if (req.url.startsWith("/api/admin/agent-jobs")) return json(200, { jobs: [] });
      if (req.url.startsWith("/api/admin/errors")) return json(200, { errors: [] });
      if (req.url.startsWith("/api/admin/intrusions")) return json(200, { intrusions: [] });
      if (req.url.startsWith("/api/admin/agent-events")) return json(200, { events: [] });
      if (req.url === "/api/admin/truth") return json(200, { at: "2026-12-27T00:00:00Z", ai: { gemini: true }, imageScan: false, note: "mock truth" });
      if (req.url === "/api/admin/agents/chat" && req.method === "POST") {
        let parsed = {};
        try { parsed = JSON.parse(body || "{}"); } catch (_) {}
        return json(200, { reply: "mock reply to " + String(parsed.message || ""), agent: parsed.agent || "", source: "facts" });
      }
      return json(404, { error: "mock: not found" });
    });
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => resolve({ server, seen }));
  });
}

(async () => {
  const mockPort = await freePort();
  const cmdPort = await freePort();
  const { server: mock, seen } = await startMockServer(mockPort);

  // Same env shape as a real local run: server/.env contributes PORT (the
  // backend port). Command must use COMMAND_PORT and proxy to PORT by default.
  const child = spawn(process.execPath, ["command.js"], {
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
  let logs = "";
  child.stdout.on("data", (d) => (logs += d));
  child.stderr.on("data", (d) => (logs += d));

  const base = `http://127.0.0.1:${cmdPort}`;
  const ready = await waitFor(`${base}/health`);
  if (!ready) {
    console.error("Command did not start. Logs:\n" + logs);
    mock.close();
    child.kill();
    process.exit(1);
  }

  try {
    console.log("\n1. Startup and config");
    const health = await fetch(`${base}/health`);
    const healthBody = await health.json();
    check("Command listens on COMMAND_PORT locally, not backend PORT", health.status === 200 && healthBody.port === cmdPort, "port=" + healthBody.port);
    check("Command gained no EADDRINUSE (it did not steal PORT)", !/EADDRINUSE/.test(logs), logs);

    const cfg = await fetch(`${base}/config.js`);
    const cfgText = await cfg.text();
    check("GET /config.js is served without entry cookie", cfg.status === 200, "status=" + cfg.status);
    check("config.js has window.APP_CONFIG with Supabase URL + anon key + ready", /window\.APP_CONFIG\s*=\s*\{/.test(cfgText) && cfgText.includes(`\"supabaseUrl\":\"http://127.0.0.1:${mockPort}\"`) && cfgText.includes("\"supabaseAnonKey\":\"test-anon-key\"") && cfgText.includes("\"ready\":true"));
    check("config.js contains no PIN and no entry key", !/pin/i.test(cfgText) && !cfgText.includes(ENTRY_KEY));

    console.log("\n2. Hidden door and signed entry cookie");
    const noCookie = await fetch(`${base}/command`, { redirect: "manual" });
    check("GET /command without entry cookie -> 404", noCookie.status === 404, "status=" + noCookie.status);
    const loginNoCookie = await fetch(`${base}/command/login`, { redirect: "manual" });
    check("GET /command/login without entry cookie -> 404", loginNoCookie.status === 404, "status=" + loginNoCookie.status);
    const staticNoCookie = await fetch(`${base}/command/command-auth.js`, { redirect: "manual" });
    check("GET static asset without entry cookie -> 404", staticNoCookie.status === 404, "status=" + staticNoCookie.status);
    const forged = await fetch(`${base}/command/customers`, { redirect: "manual", headers: { Cookie: "vx_command_entry=anything" } });
    check("forged entry cookie (arbitrary value) -> 404", forged.status === 404, "status=" + forged.status);
    const forgedSigned = await fetch(`${base}/command/customers`, { redirect: "manual", headers: { Cookie: "vx_command_entry=deadbeef:" + (Date.now() + 999999) } });
    check("forged entry cookie (looks signed) -> 404", forgedSigned.status === 404, "status=" + forgedSigned.status);
    const apiNoEntry = await fetch(`${base}/api/admin/users`, { headers: { Authorization: "Bearer good-token" } });
    check("API without entry cookie -> 404 (door hides API too)", apiNoEntry.status === 404, "status=" + apiNoEntry.status);
    const wrongDoor = await fetch(`${base}/wrong-entry-key`, { redirect: "manual" });
    check("wrong door path -> 404", wrongDoor.status === 404, "status=" + wrongDoor.status);

    const door = await fetch(`${base}/${ENTRY_KEY}`, { redirect: "manual" });
    const setCookie = door.headers.get("set-cookie") || "";
    const cookie = setCookie.split(";")[0];
    check("valid door path -> 302 to /command", door.status === 302 && door.headers.get("location") === "/command", "status=" + door.status + " loc=" + door.headers.get("location"));
    check("door sets HttpOnly entry cookie", /vx_command_entry=/.test(setCookie) && /HttpOnly/i.test(setCookie));
    check("door cookie is not Secure on plain http", !/;\s*Secure/i.test(setCookie), setCookie.replace(/=[^;]+/, "=<redacted>"));
    const H = { Cookie: cookie };

    console.log("\n3. Pages and static assets behind the door");
    const pages = ["", "/login", "/workforce", "/brain", "/tasks", "/finance", "/growth", "/health", "/security", "/approvals", "/audit", "/customers", "/settings"];
    for (const p of pages) {
      const r = await fetch(`${base}/command${p}`, { headers: H });
      check(`/command${p || " (overview)"} with cookie -> 200`, r.status === 200, "status=" + r.status);
    }
    const loginHtml = await (await fetch(`${base}/command/login`, { headers: H })).text();
    check("login page fetches /config.js and stores refresh token", loginHtml.includes('fetch("/config.js")') && loginHtml.includes("vx_command_refresh"));
    check("login page has no PIN prompt", !/pin/i.test(loginHtml));
    const authJs = await (await fetch(`${base}/command/command-auth.js`, { headers: H })).text();
    check("command-auth.js served with refresh + 401 handling", authJs.includes("refresh_token") && authJs.includes("Authorization") && authJs.includes("/command/login"));
    let missingHelper = [];
    for (const p of pages.filter((x) => x && x !== "/login")) {
      const html = await (await fetch(`${base}/command${p}`, { headers: H })).text();
      if (!html.includes("command-auth.js")) missingHelper.push(p);
    }
    check("all signed-in Command pages load the shared auth helper", missingHelper.length === 0, missingHelper.join(", "));
    const hideShowIndex = await (await fetch(`${base}/command`, { headers: H })).text();
    check("overview page loads shared auth helper before command.js", hideShowIndex.indexOf("command-auth.js") > -1 && hideShowIndex.indexOf("command-auth.js") < hideShowIndex.indexOf("/command/command.js"));

    console.log("\n4. API auth + proxy");
    const noToken = await fetch(`${base}/api/admin/users`, { headers: H });
    const noTokenBody = await noToken.json().catch(() => ({}));
    check("proxy users without token -> 401 Please log in.", noToken.status === 401 && noTokenBody.error === "Please log in.", JSON.stringify(noTokenBody));
    const fakeToken = await fetch(`${base}/api/admin/users`, { headers: { ...H, Authorization: "Bearer fake.token.value" } });
    const fakeBody = await fakeToken.json().catch(() => ({}));
    check("proxy users with fake token -> 401 Session expired.", fakeToken.status === 401 && fakeBody.error === "Session expired.", JSON.stringify(fakeBody));
    const otherOwner = await fetch(`${base}/api/admin/users`, { headers: { ...H, Authorization: "Bearer other-owner-token" } });
    const otherBody = await otherOwner.json().catch(() => ({}));
    check("proxy users with non-owner Supabase account -> 403 Not authorized.", otherOwner.status === 403 && otherBody.error === "Not authorized.", JSON.stringify(otherBody));
    const good = await fetch(`${base}/api/admin/users`, { headers: { ...H, Authorization: "Bearer good-token" } });
    const goodBody = await good.json().catch(() => ({}));
    check("proxy users with owner token -> 200 with user list", good.status === 200 && Array.isArray(goodBody.users) && goodBody.users.length === 2, "status=" + good.status);
    const proxied = seen.filter((x) => x.url === "/api/admin/users").pop();
    check("proxy forwarded Authorization to backend (default backend = PORT)", proxied && proxied.auth === "Bearer good-token", proxied && proxied.auth);
    const blocked = await fetch(`${base}/api/admin/not-whitelisted`, { headers: { ...H, Authorization: "Bearer good-token" } });
    check("non-whitelisted endpoint -> 404 Endpoint not available in Command.", blocked.status === 404);

    console.log("\n5. Owner proof on proxied calls");
    const usersCall = seen.filter((x) => x.method === "GET" && x.url === "/api/admin/users").pop();
    check("proxy signs backend calls with X-Vertex-Command", usersCall && verifyProof(PROXY_SECRET, usersCall.proof, { method: "GET", urlPath: "/api/admin/users", authorization: "Bearer good-token" }), usersCall && usersCall.proof);
    check("proof is bound to method + URL + owner token", usersCall && !verifyProof(PROXY_SECRET, usersCall.proof, { method: "POST", urlPath: "/api/admin/users", authorization: "Bearer good-token" }) && !verifyProof(PROXY_SECRET, usersCall.proof, { method: "GET", urlPath: "/api/admin/users", authorization: "Bearer other-token" }) && !verifyProof("other-secret", usersCall.proof, { method: "GET", urlPath: "/api/admin/users", authorization: "Bearer good-token" }));
    const truth = await fetch(`${base}/api/admin/truth`, { headers: { ...H, Authorization: "Bearer good-token" } });
    const truthBody = await truth.json().catch(() => ({}));
    const truthCall = seen.filter((x) => x.url === "/api/admin/truth").pop();
    check("newly whitelisted GET /api/admin/truth is proxied with proof", truth.status === 200 && truthBody.note === "mock truth" && truthCall && verifyProof(PROXY_SECRET, truthCall.proof, { method: "GET", urlPath: "/api/admin/truth", authorization: "Bearer good-token" }), "status=" + truth.status);
    const chatRes = await fetch(`${base}/api/admin/agents/chat`, {
      method: "POST",
      headers: { ...H, Authorization: "Bearer good-token", "Content-Type": "application/json" },
      body: JSON.stringify({ agent: "001", message: "hi" })
    });
    const chatBody = await chatRes.json().catch(() => ({}));
    const chatCall = seen.filter((x) => x.url === "/api/admin/agents/chat").pop();
    check("POST /api/admin/agents/chat is proxied with body + POST-bound proof", chatRes.status === 200 && chatBody.reply === "mock reply to hi" && chatCall && verifyProof(PROXY_SECRET, chatCall.proof, { method: "POST", urlPath: "/api/admin/agents/chat", authorization: "Bearer good-token" }), JSON.stringify(chatBody));
    const brainPost = await fetch(`${base}/api/brain`, {
      method: "POST",
      headers: { ...H, Authorization: "Bearer good-token", "Content-Type": "application/json" },
      body: "{}"
    });
    check("non-existent /api/brain POST is not whitelisted", brainPost.status === 404, "status=" + brainPost.status);
    const healthRes = await fetch(`${base}/api/health`, { headers: { ...H, Authorization: "Bearer good-token" } });
    const healthCall = seen.filter((x) => x.method === "GET" && x.url === "/api/health").pop();
    check("GET /api/health is proxied with a signed proof", healthRes.status === 200 && healthCall && verifyProof(PROXY_SECRET, healthCall.proof, { method: "GET", urlPath: "/api/health", authorization: "Bearer good-token" }), "status=" + healthRes.status);

    console.log("\n6. Customers page fields / no fake zeros");
    const customersHtml = await (await fetch(`${base}/command/customers`, { headers: H })).text();
    check("customers page uses pair_scans + image_scans (not u.scans)", customersHtml.includes("pair_scans") && customersHtml.includes("image_scans") && !customersHtml.includes("u.scans"));
    check("customers page shows em dash for unknown balance/banned", customersHtml.includes("&mdash;") && customersHtml.includes("BAL_UNKNOWN"));
    check("customers page no longer coerces missing balance to 0", !customersHtml.includes("u.balance||0"));
  } catch (err) {
    fail++;
    console.error("Unexpected error:", err);
  } finally {
    try { child.kill(); } catch (_) {}
    try { mock.close(); } catch (_) {}
  }

  console.log(`\n${pass}/${pass + fail} passed`);
  process.exit(fail ? 1 : 0);
})();
