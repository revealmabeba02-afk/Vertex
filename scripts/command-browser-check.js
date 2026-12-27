// Vertex Command — headless browser check (local only, mock backend).
//
// Starts a mock Supabase/backend server plus the real server/command.js, then
// drives headless Chrome through the real owner flow:
//   door -> /command -> /command/login (Supabase initialises from /config.js)
//   -> fresh token: overview shows 13 users, Customers shows real fields
//      (balance 7, 5 scans, No; unknown balance/scans -> em dash, banned Yes)
//   -> expired token + valid refresh: auto-renews and loads Customers
//   -> expired token + rejected refresh: redirects to /command/login
//
// Run: node scripts/command-browser-check.js

const http = require("http");
const net = require("net");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "..");
const SERVER_DIR = path.join(ROOT, "server");
const SHOTS_DIR = path.join(ROOT, "docs", "screenshots");
const ENTRY_KEY = "test-entry-key-7f3c9a2e5b";
const OWNER_EMAIL = "owner@example.test";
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
const USERS = [
  { id: "11111111-1111-1111-1111-111111111111", email: "alpha@example.test", full_name: "Alpha", created_at: "2026-12-01T00:00:00Z", last_sign_in_at: "2026-12-26T10:00:00Z", banned: false, balance: 7, pair_scans: 2, image_scans: 3, paid_usd: 0, paid_scans: 0 },
  { id: "22222222-2222-2222-2222-222222222222", email: "beta@example.test", full_name: "Beta", created_at: "2026-12-02T00:00:00Z", last_sign_in_at: null, banned: true, balance: null, pair_scans: null, image_scans: null, paid_usd: 0, paid_scans: 0 }
];

function startMock(port) {
  const apiAuths = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      // Supabase sends CORS headers; the refresh call is cross-origin from the Command page.
      const cors = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
        "Access-Control-Allow-Methods": "POST, GET, OPTIONS"
      };
      if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
      const json = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json", ...cors }); res.end(JSON.stringify(obj)); };
      const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
      if (req.url.startsWith("/auth/v1/user")) {
        if (!token || token === "fake.token.value") return json(401, { error: "invalid token" });
        return json(200, { id: "u-owner", email: OWNER_EMAIL });
      }
      if (req.url.startsWith("/auth/v1/token")) {
        let parsed = {};
        try { parsed = JSON.parse(body || "{}"); } catch (_) {}
        if (parsed.refresh_token === "valid-refresh" || parsed.refresh_token === "rotated-refresh-token") {
          return json(200, { access_token: FRESH_JWT, refresh_token: "rotated-refresh-token", expires_in: 3600, token_type: "bearer", user: { id: "u-owner", email: OWNER_EMAIL } });
        }
        return json(400, { error: "invalid_grant", error_description: "Invalid Refresh Token" });
      }
      if (req.url === "/api/admin/users") {
        if (!token) return json(401, { error: "Please log in." });
        apiAuths.push(token);
        return json(200, { users: USERS, source_visits: [] });
      }
      if (req.url === "/api/admin/broker-accounts") return json(200, { accounts: [] });
      if (req.url === "/api/health") return json(200, { ok: true, provider: "mock-backend", accounts: true, credits: true, uptimeSec: 120 });
      if (req.url.startsWith("/api/admin/stats")) {
        return json(200, {
          totalUsers: 13, payingUsers: 0, totalRevenue: 0, scansToday: 0, loggedInToday: 1, loggedIn7d: 1, pendingCount: 0, pendingAmountUsd: 0, activeScannersToday: 0,
          scans7d: 0, scans14d: 0, activeScanners7d: 0, scansByDay: [], loggedInTodayUsers: [], pendingOrders: []
        });
      }
      if (req.url.startsWith("/api/admin/agent-jobs")) return json(200, { jobs: [] });
      if (req.url.startsWith("/api/admin/errors")) return json(200, { errors: [] });
      if (req.url.startsWith("/api/admin/intrusions")) return json(200, { intrusions: [] });
      if (req.url.startsWith("/api/admin/agent-events")) return json(200, { events: [] });
      return json(404, { error: "mock: not found" });
    });
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => resolve({ server, apiAuths }));
  });
}

(async () => {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const chrome = findChrome();
  if (!chrome) { console.log("SKIP: Chrome/Edge not found for browser check."); process.exit(0); }

  const mockPort = await freePort();
  const cmdPort = await freePort();
  const dbgPort = await freePort();
  const { server: mock, apiAuths } = await startMock(mockPort);
  const cmd = spawn(process.execPath, ["command.js"], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      PORT: String(mockPort),
      COMMAND_PORT: String(cmdPort),
      ADMIN_ENTRY_KEY: ENTRY_KEY,
      ADMIN_EMAIL: OWNER_EMAIL,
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
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id); pending.delete(msg.id);
        msg.error ? p.rej(new Error(JSON.stringify(msg.error))) : p.res(msg.result);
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
