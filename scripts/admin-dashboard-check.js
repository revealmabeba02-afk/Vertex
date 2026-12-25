#!/usr/bin/env node
// Admin dashboard overview verification.
//
// Confirms /admin and Vertex Command show real usage, daily logins and
// open/pending checkouts, that checkout-open marks a pending order, and that
// the overview builder computes correct UTC-day figures from real row shapes.
// Read-only: boots an isolated local server and makes local requests only.

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const server = read("server/server.js");
const adminHtml = read("pages/admin.html");
const commandHtml = read("command/pages/index.html");
const commandJs = read("command/public/command.js");
const commandCss = read("command/public/command.css");
const commandServer = read("server/command.js");
const appJs = read("public/app.js");
const payPage = read("customer/pages/pay.html");

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("ok   " + name);
  } catch (err) {
    failed += 1;
    console.log("FAIL " + name + " - " + err.message);
  }
}

test("stats endpoint returns usage, daily logins and pending checkouts", () => {
  assert(server.includes("function buildAdminOverview("), "overview builder must exist");
  assert(server.includes("scansToday,") && server.includes("scans7d,") && server.includes("scansByDay,"), "usage fields must be returned");
  assert(server.includes("activeScannersToday,") && server.includes("activeScanners7d,"), "active scanner counts must be returned");
  assert(server.includes("loggedInToday,") && server.includes("loggedIn7d,") && server.includes("loggedInTodayUsers:"), "daily login fields must be returned");
  assert(server.includes("pendingCount:") && server.includes("pendingAmountUsd,") && server.includes("pendingOrders: pendingList"), "pending checkout fields must be returned");
  assert(server.includes('admin_list_users_secure'), "login counts must read admin_list_users_secure (last_sign_in_at)");
  assert(server.includes('"admin_scan_analytics"'), "usage must read admin_scan_analytics");
  assert(server.includes('admin_list_pending_orders_secure'), "pending must read admin_list_pending_orders_secure");
  assert(server.includes('"admin_recent_scans_secure"'), "scanner counts must read admin_recent_scans_secure");
  assert(server.includes("...overview,"), "stats response must include the overview fields");
});

test("opening checkout creates/reuses a pending order, claims reuse it", () => {
  assert(server.includes('app.post("/api/credits/checkout-open", requireUser'), "checkout-open route required");
  assert(server.includes("id: order?.id || null,") && server.includes("status: order?.status || \"pending\","), "checkout-open must return the pending order");
  assert(server.includes("async function findOwnPendingOrder("), "own pending order lookup required");
  assert(server.includes("claimOrder = await findOwnPendingOrder(req.user, orderId, bundle);"), "claim must reuse the opened order");
  // Recent pending reuse must happen before creating another order.
  const fnStart = server.indexOf("async function createCreditOrder(req, bundle) {");
  const fnEnd = server.indexOf("// Only the caller's own pending order", fnStart);
  const fn = server.slice(fnStart, fnEnd);
  assert(fn.indexOf("findRecentPendingOrder") > 0, "createCreditOrder must check recent pending orders");
  assert(fn.indexOf("findRecentPendingOrder") < fn.indexOf("create_credit_order_idempotent"), "recent pending reuse must come first");
  assert(appJs.includes('fetch("/api/credits/checkout-open"'), "app.js must mark checkout open");
  assert(appJs.includes("orderId: paypalPanel.dataset.orderId || undefined,"), "app.js claim must pass orderId");
  assert(payPage.includes('"/api/credits/checkout-open"'), "pay page must mark checkout open");
  assert(payPage.includes("orderId: openedOrderIds[selected] || undefined,"), "pay claim must pass orderId");
});

test("/admin overview shows usage, daily logins and open checkouts", () => {
  assert(adminHtml.includes('id="overview-pulse"'), "overview pulse section required");
  assert(adminHtml.includes('id="pulse-scans-today"') && adminHtml.includes('id="pulse-scans-7d"'), "usage cards required");
  assert(adminHtml.includes('id="pulse-scanners-today"'), "active scanners card required");
  assert(adminHtml.includes('id="pulse-usage-bars"'), "usage bars required");
  assert(adminHtml.includes('id="pulse-logins-today"') && adminHtml.includes('id="pulse-login-list"'), "daily login cards/list required");
  assert(adminHtml.includes('id="pulse-pending-count"') && adminHtml.includes('id="pulse-pending-list"'), "pending/open checkout cards/list required");
  assert(adminHtml.includes("function wireOverviewPulse(authHeader)"), "overview loader required");
  assert(adminHtml.includes('safeCall("overview pulse", () => wireOverviewPulse(authHeader));'), "overview loader must start at boot");
  assert(adminHtml.includes("d.loggedInTodayUsers"), "loader must render real login rows");
  assert(adminHtml.includes("d.pendingOrders.slice(0, 8)"), "loader must render real pending orders");
  assert(adminHtml.includes("d.scansByDay"), "loader must render real scans per day");
});

test("Vertex Command overview is wired to real stats", () => {
  assert(commandHtml.includes('id="m-scans"') && commandHtml.includes('id="m-logins"'), "top metrics required");
  assert(commandHtml.includes('id="m-current-checkouts"'), "open checkout metric required");
  assert(commandHtml.includes('id="usage-bars"') && commandHtml.includes('id="login-list"') && commandHtml.includes('id="pending-list"'), "overview sections required");
  assert(commandJs.includes('api("/api/admin/stats")'), "Command must fetch /api/admin/stats");
  assert(commandJs.includes("s.scansByDay") && commandJs.includes("s.loggedInTodayUsers") && commandJs.includes("s.pendingOrders"), "Command must render real overview fields");
  assert(commandJs.includes("function renderBars("), "usage bar renderer required");
  assert(commandCss.includes(".cmd-bar-fill") && commandCss.includes(".cmd-list-row"), "overview CSS required");
  assert(commandServer.includes('"/api/admin/stats"'), "stats endpoint must stay whitelisted in Command proxy");
});

test("overview builder computes UTC-day usage, logins and pending totals", () => {
  const start = server.indexOf("function adminUtcDayKey(value) {");
  const end = server.indexOf('app.get("/api/admin/stats", requireUser', start);
  assert(start > 0 && end > start, "builder block must exist");
  const code = server.slice(start, end);
  const helpers = new Function(code + "; return { adminUtcDayKey, adminRecentUtcDays, buildAdminOverview };")();
  const now = new Date();
  const today = helpers.adminUtcDayKey(now);
  const earlier = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000);
  const earlierKey = helpers.adminUtcDayKey(earlier);
  const recent = new Date(now.getTime() - 25 * 60 * 60 * 1000);
  const days = helpers.adminRecentUtcDays(14);
  const perDay = days.map((day) => ({
    day,
    scans: day === today ? 4 : day === earlierKey ? 2 : 0
  }));
  const out = helpers.buildAdminOverview({
    users: [
      { id: "u1", email: "a@example.com", last_sign_in_at: now.toISOString() },
      { id: "u2", email: "b@example.com", last_sign_in_at: earlier.toISOString() },
      { id: "u3", email: "c@example.com", last_sign_in_at: recent.toISOString() },
      { id: "u4", email: "d@example.com", last_sign_in_at: null }
    ],
    analytics: { per_day: perDay, top_pairs: [{ pair: "EURUSD", scans: 6 }] },
    pendingOrders: [
      { id: "o1", email: "a@example.com", bundle: "quick", scans: 10, amount_usd: 4.99, created_at: now.toISOString() },
      { id: "o2", email: "b@example.com", bundle: "starter", scans: 20, amount_usd: 8.99, created_at: earlier.toISOString() }
    ],
    recentScans: [
      { id: "s1", email: "A@example.com", created_at: now.toISOString() },
      { id: "s2", email: "a@example.com", created_at: now.toISOString() },
      { id: "s3", email: "b@example.com", created_at: earlier.toISOString() }
    ],
    now
  });
  assert.strictEqual(out.today, today);
  assert.strictEqual(out.scansToday, 4, "today scans");
  assert.strictEqual(out.scans7d, 6, "7d scans");
  assert.strictEqual(out.scans14d, 6, "14d scans");
  assert.strictEqual(out.scansByDay.length, 14, "14 day series");
  assert.strictEqual(out.activeScannersToday, 1, "distinct emails scanning today");
  assert.strictEqual(out.activeScanners7d, 2, "distinct emails scanning 7d");
  assert.strictEqual(out.loggedInToday, 1, "users with last sign-in today");
  assert.strictEqual(out.loggedIn7d, 3, "users with last sign-in in last 7d");
  assert.strictEqual(out.loggedInTodayUsers.length, 1);
  assert.strictEqual(out.loggedInTodayUsers[0].email, "a@example.com");
  assert.strictEqual(out.pendingCount, 2);
  assert.strictEqual(out.pendingAmountUsd, 13.98);
  assert.strictEqual(out.pendingOrders[0].email, "b@example.com", "oldest pending first");
  assert.strictEqual(out.pendingOrders[0].ageMinutes, 3 * 24 * 60);
  // Missing/failed sources stay null instead of becoming fake zeroes.
  const missing = helpers.buildAdminOverview({ users: null, analytics: null, pendingOrders: null, recentScans: null, now });
  assert.strictEqual(missing.scansToday, null);
  assert.strictEqual(missing.loggedInToday, null);
  assert.strictEqual(missing.pendingCount, null);
  assert.strictEqual(missing.activeScannersToday, null);
});

(async () => {
  const port = 3983;
  const env = {
    ...process.env,
    VERTEX_ISOLATION: "1",
    WATCH_ENABLED: "false",
    OPS_AGENT_ENABLED: "false",
    DAILY_AGENT_ENABLED: "false",
    DAILY_REACH_ENABLED: "false",
    INBOX_POLL_MS: "0",
    PORT: String(port)
  };
  const child = spawn(process.execPath, ["server.js"], { cwd: path.join(root, "server"), env, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  child.stdout.on("data", (d) => { logs += d.toString(); });
  child.stderr.on("data", (d) => { logs += d.toString(); });
  const base = "http://127.0.0.1:" + port;
  let up = false;
  for (let i = 0; i < 60; i += 1) {
    try {
      const r = await fetch(base + "/config.js");
      if (r.ok) { up = true; break; }
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!up) {
    failed += 1;
    console.log("FAIL isolated server did not start on local test port");
    console.log(logs.split(/\r?\n/).slice(-12).join("\n"));
    try { child.kill(); } catch (_) {}
    console.log(`\n${passed}/${passed + failed} passed`);
    process.exit(1);
  }
  try {
    const statsRes = await fetch(base + "/api/admin/stats");
    test("runtime stats endpoint requires an admin login", () => {
      assert(statsRes.status === 401 || statsRes.status === 403, "expected 401/403, got " + statsRes.status);
    });
    for (const route of ["/api/credits/checkout-open", "/api/credits/paypal-claim"]) {
      const r = await fetch(base + route, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bundle: "quick" })
      });
      test("runtime " + route + " requires login", () => {
        // requireUser rejects at the auth gate: 401 normally, 503 when the
        // isolated server has no accounts backend configured. Never 200.
        assert(r.status === 401 || r.status === 503, "expected 401/503, got " + r.status);
      });
    }
    const adminRes = await fetch(base + "/admin");
    const adminText = await adminRes.text();
    test("runtime /admin does not leak the dashboard without the PIN", () => {
      assert(!adminText.includes('id="overview-pulse"'), "overview must be behind the admin gate");
    });
  } catch (err) {
    failed += 1;
    console.log("FAIL runtime checks - " + err.message);
  } finally {
    try { child.kill(); } catch (_) {}
  }
  console.log(`\n${passed}/${passed + failed} passed`);
  process.exit(failed ? 1 : 0);
})();
