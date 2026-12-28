#!/usr/bin/env node
// Vertex Command — static page + proxy whitelist + owner proof checks.
// Offline only: no server, database, provider or customer data.
//
// Run: node scripts/command-pages-check.js

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const commandProof = require("../server/commandProof");

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log("  ok   " + name); }
  catch (e) { fail++; console.log("  FAIL " + name + " :: " + (e && e.message || e)); }
}

const PAGE_FILES = [
  "index.html", "workforce.html", "brain.html", "tasks.html", "finance.html",
  "growth.html", "health.html", "security.html", "approvals.html", "audit.html",
  "customers.html", "settings.html"
];
const pages = {};
for (const f of PAGE_FILES) pages[f] = read("command/pages/" + f);
const loginHtml = read("command/pages/login.html");
const css = read("command/public/command.css");
const commandJs = read("command/public/command.js");
const authJs = read("command/public/command-auth.js");
const proxyJs = read("server/command.js");
const serverJs = read("server/server.js");
const envExample = read("server/.env.example");

function extractArray(src, name) {
  const m = src.match(new RegExp("const " + name + "\\s*=\\s*\\[([\\s\\S]*?)\\];"));
  assert(m, "missing array " + name);
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}
const allowedGet = extractArray(proxyJs, "ALLOWED_GET");
const allowedPost = extractArray(proxyJs, "ALLOWED_POST");
const allowedAll = allowedGet.concat(allowedPost);

console.log("\n1. Every page has a measured connection indicator (no hardcoded Online)");
for (const f of PAGE_FILES) {
  test(f + " has #cmd-conn and no hardcoded green status", () => {
    assert(pages[f].includes('id="cmd-conn"'), "missing #cmd-conn");
    assert(!/status-dot--green"><\/span>\s*(Online|Read-only|Pending actions)/.test(pages[f]), "hardcoded status label");
    assert(pages[f].includes("/command/command-auth.js"), "missing auth helper");
  });
}
test("overview label says Agents Active (24h), not Agents Online", () => {
  assert(pages["index.html"].includes("Agents Active (24h)"));
  assert(!/Agents Online/.test(pages["index.html"]));
});
test("command-auth.js paints connection state from /api/health", () => {
  assert(authJs.includes('api("/api/health")'));
  assert(authJs.includes("Backend OK") && authJs.includes("Backend unreachable"));
  assert(authJs.includes("initConnectionStatus"));
});
test("login page has no PIN prompt", () => {
  assert(!/\bpin\b/i.test(loginHtml));
});

console.log("\n2. API calls made by Command pages are all whitelisted");
const sources = Object.values(pages).concat([commandJs]);
const calls = [];
for (const src of sources) {
  for (const m of src.matchAll(/api\(\s*(["'])([^"']+)\1/g)) calls.push(m[2].split("?")[0]);
}
const uniqueCalls = [...new Set(calls)].sort();
test("pages call /api endpoints (" + uniqueCalls.length + " literals)", () => {
  assert(uniqueCalls.length >= 20, "suspiciously few API calls: " + uniqueCalls.join(", "));
});
for (const url of uniqueCalls) {
  test("whitelisted: " + url, () => {
    if (url.endsWith("/")) {
      const hit = allowedAll.some((p) => p.startsWith(url) && p.includes(":"));
      assert(hit, "dynamic prefix not covered by whitelist: " + url);
    } else {
      assert(allowedAll.includes(url), "not in ALLOWED_GET/POST: " + url);
    }
  });
}
test("removed/non-existent routes are gone from pages and proxy", () => {
  for (const bad of ["/api/brain\"", "/api/brain/phone-test", "/api/credits/balance", "/api/admin/analytics"]) {
    assert(!Object.values(pages).join("\n").includes(bad), "page still references " + bad);
    assert(!proxyJs.includes(bad), "proxy still whitelists " + bad);
  }
});
test("every whitelisted route is referenced by a page", () => {
  const allPageSrc = Object.values(pages).join("\n") + "\n" + commandJs;
  for (const p of allowedAll) {
    const stem = p.replace(/\/:[^/]+.*$/, "/");
    const exact = allPageSrc.includes(p);
    const prefix = p.includes(":") && allPageSrc.includes(stem);
    assert(exact || prefix, "unused whitelist entry: " + p);
  }
});

console.log("\n3. Command pages render the real backend response shapes");
test("brain.html chats via /api/admin/agents/chat and lists agents from agent-roles", () => {
  const p = pages["brain.html"];
  assert(p.includes('api("/api/admin/agents/chat"'));
  assert(p.includes('api("/api/admin/agent-roles")'));
  assert(p.includes("data-agent"));
  assert(!p.includes('api("/api/brain"'));
  assert(!p.includes("selectAgent('follower')"));
});
test("workforce.html handles all nine agent ids and shows queue + history", () => {
  const p = pages["workforce.html"];
  for (const id of ["001", "002", "003", "004", "q2", "q3", "p1", "opencode", "support"]) {
    assert(p.includes('"' + id + '"'), "missing agent id " + id);
    assert(css.includes(".cmd-agent-avatar--" + id), "missing avatar style " + id);
  }
  assert(p.includes("tasks.queue") && p.includes("tasks.history"));
});
test("workforce.html is a data-driven Agent Command Centre (edges only from real state)", () => {
  const p = pages["workforce.html"];
  assert(p.includes('id="agent-topology"') && p.includes('id="agent-links"'), "missing topology + svg layer");
  assert(p.includes("function collectEdges()") && p.includes('type: "connection"') && p.includes('type: "delegation"'));
  assert(p.includes("c && c.connected"), "connection edges must check connector state");
  assert(p.includes("state.delegations"), "delegation edges must read recorded delegations");
  assert(p.includes("taskId"), "delegation edges must carry the real task id");
  assert(!/setInterval\([^)]*drawLinks/.test(p), "edges must not be animated decoratively");
  assert(p.includes("No activity yet"), "missing honest empty-activity fallback");
  for (const ep of ['api("/api/admin/engine/delegate"', 'api("/api/admin/engine/scheduler/start"', 'api("/api/admin/engine/scheduler/stop"', '"/api/admin/engine/memory?agent="']) {
    assert(p.includes(ep), "missing endpoint call " + ep);
  }
  for (const action of ["run", "start", "stop", "pause", "resume"]) assert(p.includes('data-action="' + action + '"'), "missing " + action + " control");
  assert(p.includes('"/api/admin/engine/agents/"'), "missing per-agent action route");
});
test("agents.js gives all nine agents a category, charter and permissions", () => {
  const a = read("server/agents.js");
  for (const id of ["001", "002", "003", "004", "q2", "q3", "p1", "opencode", "support"]) assert(a.includes('id: "' + id + '"'), "missing agent " + id);
  assert((a.match(/category: "/g) || []).length === 9, "every agent needs a category");
  assert((a.match(/charter: "/g) || []).length === 9, "every agent needs a charter");
  assert((a.match(/permissions: \[/g) || []).length === 9, "every agent needs permissions");
});
test("server.js wires connector + scheduler at startup only outside isolation mode", () => {
  const idx = serverJs.indexOf("app.listen(");
  const boot = serverJs.slice(idx);
  const guard = boot.indexOf("if (!ISOLATED_TEST_MODE)");
  assert(guard > -1, "missing ISOLATED_TEST_MODE guard");
  const block = boot.slice(guard);
  assert(block.includes("agentConnector.connectAllAgents()"), "connector never connected on startup");
  assert(block.includes("agentScheduler.startSchedulers()"), "scheduler never started on startup");
});
test("scheduler + per-agent controls are owner-gated (requireUser + ADMIN_EMAIL)", () => {
  const routes = read("server/agentsRoutes.js");
  for (const ep of [
    "/api/admin/engine/delegate", "/api/admin/engine/scheduler/start", "/api/admin/engine/scheduler/stop",
    "/api/admin/engine/agents/:id/run", "/api/admin/engine/agents/:id/start", "/api/admin/engine/agents/:id/stop",
    "/api/admin/engine/agents/:id/pause", "/api/admin/engine/agents/:id/resume"
  ]) {
    const idx = routes.indexOf('"' + ep + '"');
    assert(idx > -1, "missing route " + ep);
    const block = routes.slice(idx, idx + 300);
    assert(block.includes("requireUser"), ep + " missing requireUser");
    assert(block.includes("ADMIN_EMAIL"), ep + " missing ADMIN_EMAIL check");
  }
});
test("delegation edges are backed by recorded engine audit delegations", () => {
  const eng = read("server/agentEngine.js");
  assert(eng.includes("function getDelegations"), "missing getDelegations");
  assert(eng.includes('e.action === "delegation" && e.from && e.to'), "delegations must filter real audit records");
  assert(eng.includes("taskId: t.id"), "delegation audit must record the real task id");
  const routes = read("server/agentsRoutes.js");
  assert(routes.includes("delegations: engine.getDelegations(30)"), "status must expose recorded delegations");
});
test("finance.html uses stats + buyers (not pending orders) for totals", () => {
  const p = pages["finance.html"];
  assert(p.includes('api("/api/admin/stats")'));
  assert(p.includes('api("/api/admin/buyers")'));
  assert(p.includes("s.totalRevenue") && p.includes("s.payingUsers") && p.includes("s.pendingAmountUsd"));
  assert(p.includes("pair_scans") && p.includes("image_scans"));
  assert(!p.includes("orders.filter") && !p.includes("u.balance||0") && !p.includes("u.scans||0"));
});
test("growth.html reads briefing.text/source, growth briefs[] and watcher status", () => {
  const p = pages["growth.html"];
  assert(p.includes("brief.text") && p.includes("brief.source"));
  assert(!p.includes("brief.brief"));
  assert(p.includes("gf.briefs") && p.includes("gf.runsToday") && p.includes("gf.maxRunsPerDay"));
  assert(p.includes("wf.enabled") && p.includes("wf.marketOpen") && p.includes("wf.alerts"));
  assert(!p.includes("JSON.stringify(gf.feed)"));
});
test("health.html renders admin checks[] and truth ai/money/limits", () => {
  const p = pages["health.html"];
  assert(p.includes("ah.checks") && p.includes("ah.percent"));
  assert(p.includes("ps.ai") && p.includes("ps.money") && p.includes("ps.limits"));
  assert(!p.includes("ps.providers"));
  assert(!p.includes("JSON.stringify(ah"));
});
test("security.html has working Kick and Auto-Kick controls", () => {
  const p = pages["security.html"];
  assert(p.includes('"/kick"'));
  assert(p.includes('api("/api/admin/intrusions/auto-kick"'));
  assert(p.includes("data-kick") && p.includes("autokick-toggle"));
});
test("approvals.html lists pending orders without a status filter, and adjusts credits", () => {
  const p = pages["approvals.html"];
  assert(p.includes('api("/api/admin/orders")'));
  assert(!p.includes('o.status === "pending"'), "pending rows have no status column");
  assert(p.includes('"/mark-paid"'));
  assert(p.includes('api("/api/admin/credits/adjust"'));
  assert(p.includes("newBalance"));
});
test("audit.html reads data.items with actor_email/action/detail/created_at", () => {
  const p = pages["audit.html"];
  assert(p.includes("data.items"));
  assert(!p.includes("data.logs"));
  for (const f of ["actor_email", "action", "detail", "created_at"]) assert(p.includes(f), "missing " + f);
});
test("settings.html reads the real q2/q3/q4/maintenance fields", () => {
  const p = pages["settings.html"];
  for (const ep of ["/api/admin/q2", "/api/admin/q3", "/api/admin/q4", "/api/maintenance"]) assert(p.includes(ep), "missing " + ep);
  assert(p.includes("q2.retired") && p.includes("q2.autoSendEnabled"));
  assert(p.includes("q3.enabled") && p.includes("q3.retired"));
  assert(p.includes("maint.enabled"));
  assert(p.includes("q4.ready") && p.includes("q4.total") && p.includes("q4.providers"));
  assert(!p.includes("q4.enabled") && !p.includes("q2.maintenance"));
});
test("customers.html can ban/unban with audit reason, keeps first 5 columns", () => {
  const p = pages["customers.html"];
  assert(p.includes('api("/api/admin/users/ban"'));
  assert(p.includes("<th>ID</th><th>Email</th><th>Balance</th><th>Scans</th><th>Banned</th>"));
  assert(p.includes("pair_scans") && p.includes("image_scans") && p.includes("BAL_UNKNOWN"));
});
test("overview counts agents from roster + measured jobs", () => {
  assert(commandJs.includes('api("/api/admin/agent-roles")'));
  assert(commandJs.includes('api("/api/admin/agent-jobs")'));
  assert(commandJs.includes("roles.count"));
});
test("CSS: mobile bottom nav hidden on desktop and helpers exist", () => {
  assert(css.includes(".cmd-bottom-nav { display: none; }"));
  for (const cls of [".cmd-input", ".cmd-form", ".cmd-note", ".cmd-kv", ".cmd-pill", ".cmd-msg", ".cmd-muted"]) {
    assert(css.includes(cls), "missing CSS " + cls);
  }
});

console.log("\n4. Owner proof wiring (Command signs, backend verifies, PIN gate intact)");
test("Command proxy signs X-Vertex-Command for every proxied call", () => {
  assert(proxyJs.includes('require("./commandProof")'));
  assert(proxyJs.includes("signCommandProof(method, urlPath, headers.Authorization)"));
  assert(proxyJs.includes('headers["X-Vertex-Command"] = proof'));
});
test("backend global /api/admin gate accepts a valid proof before PIN check", () => {
  const start = serverJs.indexOf('app.use("/api/admin"');
  const block = serverJs.slice(start, start + 1400);
  assert(block.includes("if (commandProofValid(req)) return next();"));
  assert(block.includes("return requireAdminPin(req, res, next);"));
});
test("PIN-protected routes used by Command accept proof OR PIN cookie", () => {
  for (const [marker, endMarker] of [
    ['app.get("/api/admin/truth"', "app."],
    ['app.post("/api/admin/credits/adjust"', "app.post("],
    ['app.post("/api/admin/users/ban"', "app.post("],
    ['app.post("/api/admin/orders/:id/mark-paid"', "// --- System health"]
  ]) {
    const start = serverJs.indexOf(marker);
    assert(start > -1, "missing route " + marker);
    const end = serverJs.indexOf(endMarker, start + 10);
    const block = serverJs.slice(start, end > start ? end : start + 2500);
    assert(block.includes("!adminPinCookieIsValid(req.headers.cookie) && !commandProofValid(req)"), marker + " lacks proof bypass");
    assert(block.includes("requireUser"), marker + " lost requireUser");
  }
});
test("q4 admin routes enforce ADMIN_EMAIL", () => {
  for (const marker of ['app.get("/api/admin/q4"', 'app.post("/api/admin/q4/test"']) {
    const start = serverJs.indexOf(marker);
    assert(start > -1, "missing " + marker);
    const block = serverJs.slice(start, start + 500);
    assert(block.includes("!== ADMIN_EMAIL"), marker + " lacks owner email check");
  }
});
test(".env.example documents COMMAND_PROXY_SECRET", () => {
  assert(envExample.includes("# [FEATURE] COMMAND_PROXY_SECRET="));
});
test("proof secret is never exposed to the browser", () => {
  assert(!authJs.includes("COMMAND_PROXY_SECRET"));
  for (const f of PAGE_FILES) assert(!pages[f].includes("COMMAND_PROXY_SECRET"), f + " mentions secret");
  const cfgStart = proxyJs.indexOf('app.get("/config.js"');
  assert(cfgStart > -1, "missing /config.js handler");
  const cfgBlock = proxyJs.slice(cfgStart, proxyJs.indexOf("});", cfgStart) + 3);
  assert(!cfgBlock.includes("COMMAND_PROXY_SECRET"), "/config.js leaks the proxy secret");
});

console.log("\n5. commandProof module unit tests");
const SECRET = "unit-test-secret-0123456789";
const TS = 1700000000000;
const baseOpts = { method: "POST", urlPath: "/api/admin/orders/abc/mark-paid", authorization: "Bearer owner-token", now: TS + 1000 };
test("valid proof verifies", () => {
  const h = commandProof.sign(SECRET, baseOpts.method, baseOpts.urlPath, baseOpts.authorization, TS);
  assert.strictEqual(commandProof.verify(SECRET, h, baseOpts), true);
});
test("empty secret never signs or verifies", () => {
  const h = commandProof.sign("", baseOpts.method, baseOpts.urlPath, baseOpts.authorization, TS);
  assert.strictEqual(h, "");
  assert.strictEqual(commandProof.verify("", "123.abc", baseOpts), false);
  assert.strictEqual(commandProof.verify(SECRET, "", baseOpts), false);
});
test("wrong secret rejected", () => {
  const h = commandProof.sign(SECRET, baseOpts.method, baseOpts.urlPath, baseOpts.authorization, TS);
  assert.strictEqual(commandProof.verify("other-secret", h, baseOpts), false);
});
test("proof bound to method, URL and Authorization", () => {
  const h = commandProof.sign(SECRET, baseOpts.method, baseOpts.urlPath, baseOpts.authorization, TS);
  assert.strictEqual(commandProof.verify(SECRET, h, { ...baseOpts, method: "GET" }), false);
  assert.strictEqual(commandProof.verify(SECRET, h, { ...baseOpts, urlPath: "/api/admin/users" }), false);
  assert.strictEqual(commandProof.verify(SECRET, h, { ...baseOpts, authorization: "Bearer other-token" }), false);
  assert.strictEqual(commandProof.verify(SECRET, h, { ...baseOpts, authorization: "" }), false);
});
test("stale or future timestamp rejected", () => {
  const h = commandProof.sign(SECRET, baseOpts.method, baseOpts.urlPath, baseOpts.authorization, TS);
  assert.strictEqual(commandProof.verify(SECRET, h, { ...baseOpts, now: TS + commandProof.MAX_AGE_MS + 1 }), false);
  assert.strictEqual(commandProof.verify(SECRET, h, { ...baseOpts, now: TS - commandProof.MAX_AGE_MS - 1 }), false);
  assert.strictEqual(commandProof.verify(SECRET, h, { ...baseOpts, now: TS + commandProof.MAX_AGE_MS }), true);
});
test("tampered or malformed proofs rejected", () => {
  const h = commandProof.sign(SECRET, baseOpts.method, baseOpts.urlPath, baseOpts.authorization, TS);
  const [ts, sig] = h.split(".");
  const badSig = (sig[0] === "a" ? "b" : "a") + sig.slice(1);
  assert.strictEqual(commandProof.verify(SECRET, ts + "." + badSig, baseOpts), false);
  assert.strictEqual(commandProof.verify(SECRET, ts + "." + sig.slice(0, -2), baseOpts), false);
  assert.strictEqual(commandProof.verify(SECRET, "not-a-proof", baseOpts), false);
  assert.strictEqual(commandProof.verify(SECRET, "." + sig, baseOpts), false);
  assert.strictEqual(commandProof.verify(SECRET, "abc." + sig, baseOpts), false);
});

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
