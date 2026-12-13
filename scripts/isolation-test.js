#!/usr/bin/env node
/*
 * Vertex isolation-mode test harness.
 *
 * It never reads server/.env and never connects to a real Supabase, AI,
 * FXSynapse, Render or email provider. It starts:
 *   - a mock Supabase server on 127.0.0.1
 *   - the real Vertex server with VERTEX_ISOLATION=1
 * and asserts the isolated routes skip every provider call.
 *
 * Run: node scripts/isolation-test.js
 */

const http = require("http");
const net = require("net");
const crypto = require("crypto");
const { spawn } = require("child_process");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SERVER = path.join(ROOT, "server", "server.js");

let failures = 0;
function ok(condition, label, detail) {
  if (condition) {
    console.log("PASS  " + label);
  } else {
    failures += 1;
    console.log("FAIL  " + label + (detail ? "  -> " + detail : ""));
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

function startMockSupabase() {
  return new Promise((resolve) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      requests.push(req.method + " " + req.url);
      const send = (status, body) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.method === "GET" && req.url === "/auth/v1/user") {
        return send(200, { id: "isolation-user", email: "admin@test.local" });
      }
      if (req.method === "POST" && req.url.startsWith("/rest/v1/rpc/")) {
        const name = req.url.split("/").pop();
        const map = {
          admin_user_count: 1,
          admin_paying_users_count: 0,
          admin_paid_summary_secure: [],
          admin_list_users_secure: [],
          admin_list_broker_accounts_secure: [],
          admin_list_pending_orders_secure: [],
          admin_list_buyers_secure: [],
          admin_list_support_messages_secure: [],
          admin_get_audit_log_secure: [],
          admin_recent_scans_secure: [],
          admin_scan_analytics: { per_day: [], top_pairs: [], by_hour: [] },
          admin_month_comparison: {},
          admin_purchase_day_pattern: [],
          admin_scan_failure_summary: { total: 0, top_reasons: [] },
          admin_user_count_by_day: [],
          agent_money: {}
        };
        return send(200, map[name] !== undefined ? map[name] : []);
      }
      if (req.method === "GET" && (req.url === "/rest/v1/" || req.url === "/")) {
        return send(200, { ok: true });
      }
      return send(404, { error: "mock: not found" });
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port, requests });
    });
  });
}

function cleanBaseEnv() {
  const env = { ...process.env };
  [
    "VERTEX_ISOLATION",
    "RENDER",
    "RENDER_API_KEY",
    "SUPABASE_URL",
    "SUPABASE_ANON_KEY",
    "PUBLIC_BASE_URL",
    "ADMIN_EMAIL",
    "ADMIN_PIN",
    "ADMIN_PIN_BACKUP",
    "ADMIN_ENTRY_KEY",
    "FXSYNAPSE_API_KEY",
    "FXSYNAPSE_BASE_URL",
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "GROQ_API_KEY",
    "OPENCODE_GO_API_KEY",
    "NOTRACK_API_KEY",
    "RESEND_API_KEY",
    "METAAPI_TOKEN",
    "BINANCE_API_KEY",
    "BINANCE_API_SECRET",
    "BINANCE_PAY_ID",
    "BINANCE_PAYMENTS_ENABLED",
    "YOUTUBE_CLIENT_ID",
    "YOUTUBE_CLIENT_SECRET",
    "YOUTUBE_REFRESH_TOKEN",
    "WHOP_API_KEY",
    "WHOP_WEBHOOK_SECRET",
    "PEACH_API_KEY",
    "PEACH_WEBHOOK_SECRET",
    "YOCO_SECRET_KEY",
    "PAYPAL_ME_HANDLE",
    "PAYPAL_CHECKOUT_QUICK",
    "PAYPAL_CHECKOUT_STARTER",
    "CREDIT_FULFILL_SECRET",
    "AGENT_MONEY_SECRET",
    "CRON_SECRET",
    "SUPPORT_FULFILL_SECRET",
    "AUTO_DEPLOY_ENABLED",
    "WATCH_ENABLED",
    "OPS_AGENT_ENABLED",
    "OPS_AUTO_RESTART_ENABLED",
    "DAILY_AGENT_ENABLED",
    "DAILY_REACH_ENABLED",
    "INBOX_POLL_MS",
    "HOURLY_DIGEST",
    "SELF_TEST_ENABLED",
    "NODE_ENV"
  ].forEach((k) => delete env[k]);
  return env;
}

function isolationEnv(port, supabasePort, overrides = {}) {
  return {
    ...cleanBaseEnv(),
    VERTEX_ISOLATION: "1",
    NODE_ENV: "test",
    PORT: String(port),
    SUPABASE_URL: "http://127.0.0.1:" + supabasePort,
    SUPABASE_ANON_KEY: "isolation-anon-key-0123456789abcdef0123456789abcdef",
    PUBLIC_BASE_URL: "http://127.0.0.1:" + port,
    ADMIN_EMAIL: "admin@test.local",
    ADMIN_PIN: "isolation-pin",
    ADMIN_ENTRY_KEY: "isolation-entry-key",
    FXSYNAPSE_API_KEY: "must-be-removed-by-isolation",
    WATCH_ENABLED: "false",
    OPS_AGENT_ENABLED: "false",
    DAILY_AGENT_ENABLED: "false",
    DAILY_REACH_ENABLED: "false",
    INBOX_POLL_MS: "0",
    AUTO_DEPLOY_ENABLED: "false",
    BINANCE_PAYMENTS_ENABLED: "false",
    CREDIT_FULFILL_SECRET: "isolation-credit-secret",
    AGENT_MONEY_SECRET: "isolation-money-secret",
    CRON_SECRET: "isolation-cron-secret",
    HOURLY_DIGEST: "false",
    SELF_TEST_ENABLED: "false",
    ...overrides
  };
}

function cookieHeader(entryKey, pin) {
  const expires = Date.now() + 60 * 60 * 1000;
  const entryHmac = crypto
    .createHmac("sha256", entryKey + ":" + pin + ":entry")
    .update(String(expires))
    .digest("hex");
  const pinHmac = crypto.createHmac("sha256", pin).update(String(expires)).digest("hex");
  return (
    "vx_admin_entry=" + encodeURIComponent(expires + "." + entryHmac) +
    "; vx_admin_pin=" + encodeURIComponent(expires + "." + pinHmac)
  );
}

function request(port, pathName, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: pathName,
        method: "GET",
        headers
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          let json = null;
          try { json = JSON.parse(body); } catch { /* text */ }
          resolve({ status: res.statusCode, body, json });
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

async function waitForHealth(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await request(port, "/api/health");
      if (r.status === 200) return true;
    } catch { /* not ready */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

function spawnServer(env) {
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"]
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d.toString()));
  child.stderr.on("data", (d) => (log += d.toString()));
  return { child, getLog: () => log };
}

function spawnExpectFailure(env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER], {
      cwd: ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let log = "";
    child.stdout.on("data", (d) => (log += d.toString()));
    child.stderr.on("data", (d) => (log += d.toString()));
    const timer = setTimeout(() => {
      child.kill();
      resolve({ code: null, log, timedOut: true });
    }, 8000);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, log, timedOut: false });
    });
  });
}

async function main() {
  console.log("Vertex isolation tests\n");

  const mock = await startMockSupabase();
  const serverPort = await freePort();
  const env = isolationEnv(serverPort, mock.port);
  const { child, getLog } = spawnServer(env);

  const ready = await waitForHealth(serverPort);
  ok(ready, "isolated server starts and answers /api/health");
  if (!ready) {
    console.log("\n--- server log ---\n" + getLog());
    child.kill();
    mock.server.close();
    process.exit(1);
  }

  const logStartup = getLog();
  ok(/\[ISOLATION\] mode active/.test(logStartup), "startup logs isolation mode active");
  ok(/server\/\.env skipped/.test(logStartup), "startup confirms server/.env was skipped");

  const config = await request(serverPort, "/config.js");
  ok(config.status === 200 && /"isolation":true/.test(config.body), "config.js exposes isolation:true");
  ok(/"imageScan":false/.test(config.body), "AI/vision keys are absent (imageScan:false)");

  const cookie = cookieHeader("isolation-entry-key", "isolation-pin");
  const auth = { Authorization: "Bearer isolation-token", Cookie: cookie };

  const health = await request(serverPort, "/api/admin/health", auth);
  const aiCheck = health.json && Array.isArray(health.json.checks)
    ? health.json.checks.find((c) => /AI assistant/i.test(c.name || ""))
    : null;
  ok(health.status === 200, "health route responds 200");
  ok(!!aiCheck && /isolation/i.test(aiCheck.detail || ""), "health AI check is skipped and labelled", JSON.stringify(aiCheck));

  const briefing = await request(serverPort, "/api/admin/briefing", auth);
  ok(briefing.status === 200, "briefing route responds 200");
  ok(briefing.json && briefing.json.source === "isolation-fallback", "briefing uses isolation fallback source", JSON.stringify(briefing.json && briefing.json.source));
  ok(briefing.json && /^Isolation mode \(no AI\):/.test(briefing.json.text || ""), "briefing text is clearly labelled");

  const keyCheck = await request(serverPort, "/api/admin/key-check", auth);
  ok(keyCheck.status === 200 && keyCheck.json && keyCheck.json.isolated === true && keyCheck.json.probed === false, "key-check is disabled without a probe", keyCheck.body.slice(0, 160));

  const watch = await request(serverPort, "/api/watch/feed?full=1&limit=1", auth);
  ok(watch.status === 200, "watch feed responds 200");
  ok(watch.json && (watch.json.lastTickAt === null || watch.json.lastTickAt === undefined), "watch feed did not trigger a tick", JSON.stringify(watch.json && watch.json.lastTickAt));

  const brain = await request(serverPort, "/api/brain", auth);
  ok(brain.status === 200, "/api/brain responds 200");
  const truth = await request(serverPort, "/api/admin/truth", auth);
  ok(truth.status === 200, "/api/admin/truth responds 200");
  const orders = await request(serverPort, "/api/admin/orders", auth);
  ok(orders.status === 200 && orders.json && Array.isArray(orders.json.orders), "/api/admin/orders responds 200");
  const support = await request(serverPort, "/api/admin/support", auth);
  ok(support.status === 200 && support.json && Array.isArray(support.json.messages), "/api/admin/support responds 200");
  const stats = await request(serverPort, "/api/admin/stats", auth);
  ok(stats.status === 200, "/api/admin/stats responds 200");
  const audit = await request(serverPort, "/api/admin/audit-log", auth);
  ok(audit.status === 200 && audit.json && Array.isArray(audit.json.items), "/api/admin/audit-log responds 200");
  const status = await request(serverPort, "/api/status");
  ok(status.status === 200, "/api/status responds 200 without external calls");

  const adminPage = await request(serverPort, "/admin", auth);
  ok(adminPage.status === 200 && /admin-command\.js/.test(adminPage.body), "/admin serves the Command Center page");

  // Give any stray async work a moment, then inspect the log.
  await new Promise((r) => setTimeout(r, 500));
  const finalLog = getLog();
  const blocked = (finalLog.match(/\[ISOLATION\] Blocked outbound request/g) || []).length;
  ok(blocked === 0, "zero external outbound attempts during tested routes", blocked + " blocked");
  ok(!/FATAL/.test(finalLog), "no fatal startup errors");

  const mockRequests = mock.requests.slice();
  ok(mockRequests.every((r) => /^GET \/auth\/v1\/user$/.test(r) || /^POST \/rest\/v1\/rpc\//.test(r) || /^GET \/rest\/v1\/$/.test(r)), "mock Supabase saw only auth + RPC + root traffic");

  child.kill();
  mock.server.close();

  // Fail-closed: a production-looking PUBLIC_BASE_URL must abort startup.
  const failPort = await freePort();
  const failEnv = isolationEnv(failPort, mock.port, { PUBLIC_BASE_URL: "https://example.invalid" });
  const failResult = await spawnExpectFailure(failEnv);
  ok(failResult.code !== null && failResult.code !== 0, "startup fails closed on non-loopback PUBLIC_BASE_URL");
  ok(/PUBLIC_BASE_URL must be empty or loopback/.test(failResult.log), "fail-closed message names the problem");

  // Fail-closed: watcher must be explicitly off.
  const watchPort = await freePort();
  const watchEnv = isolationEnv(watchPort, mock.port, { WATCH_ENABLED: "true" });
  const watchResult = await spawnExpectFailure(watchEnv);
  ok(watchResult.code !== null && watchResult.code !== 0, "startup fails closed when WATCH_ENABLED is not false");

  // Outbound guard unit check (no validation, just the transport block).
  const guardCheck = await new Promise((resolve) => {
    const code = [
      "const iso = require('./server/isolation');",
      "iso.installOutboundGuard();",
      "fetch('https://example.invalid/').then(() => { console.log('UNBLOCKED'); process.exit(2); }).catch((e) => { console.log('BLOCKED:' + (e && e.code)); process.exit(0); });"
    ].join("\n");
    const child = spawn(process.execPath, ["-e", code], {
      cwd: ROOT,
      env: { ...cleanBaseEnv(), VERTEX_ISOLATION: "1", NODE_ENV: "test", WATCH_ENABLED: "false", OPS_AGENT_ENABLED: "false", DAILY_AGENT_ENABLED: "false", DAILY_REACH_ENABLED: "false", INBOX_POLL_MS: "0" },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d.toString()));
    child.stderr.on("data", (d) => (out += d.toString()));
    child.on("exit", () => resolve(out));
  });
  ok(/BLOCKED:VERTEX_ISOLATION_BLOCKED/.test(guardCheck), "outbound guard blocks non-loopback fetch", guardCheck.trim());

  // Production default is unchanged when the switch is absent.
  const defaultMode = await new Promise((resolve) => {
    const child = spawn(process.execPath, ["-e", "delete process.env.VERTEX_ISOLATION; const iso = require('./server/isolation'); console.log(String(iso.ISOLATED_TEST_MODE));"], {
      cwd: ROOT,
      env: { ...cleanBaseEnv(), NODE_ENV: "test" },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d.toString()));
    child.on("exit", () => resolve(out.trim()));
  });
  ok(defaultMode === "false", "isolation defaults off; production behaviour unchanged");

  console.log("\n" + (failures === 0 ? "ALL TESTS PASSED" : failures + " TEST(S) FAILED"));
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("Test harness error:", err);
  process.exit(1);
});
