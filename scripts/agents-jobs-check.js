#!/usr/bin/env node
// Agent roles, error feed and intrusion watchers regression check.
// Static/offline only: no database, provider, customer or credit call.

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const exists = (p) => fs.existsSync(path.join(root, p));

const server = read("server/server.js") + "\n" + read("server/agentsRoutes.js");
const admin = read("pages/admin.html");
const commandJs = read("public/admin-command.js");
const watchJs = read("public/admin-watch.js");
const errorFeed = read("server/errorFeed.js");
const intrusionFeed = read("server/intrusions.js");

const tests = [];
function test(name, fn) {
  try {
    fn();
    tests.push({ name, ok: true });
  } catch (err) {
    tests.push({ name, ok: false, error: err.message });
  }
}

test("server/agents.js exists with 9 declared agents", () => {
  assert(exists("server/agents.js"), "missing server/agents.js");
  const { getAgents, getAgentById } = require("../server/agents");
  const agents = getAgents();
  assert.strictEqual(agents.length, 9, "expected 9 agents, got " + agents.length);
  const expected = ["001", "002", "003", "004", "q2", "q3", "p1", "opencode", "support"];
  for (const id of expected) {
    const a = getAgentById(id);
    assert(a, "missing agent " + id);
    for (const key of ["id", "name", "role", "job", "schedule", "permissions"]) {
      assert(Object.prototype.hasOwnProperty.call(a, key), `agent ${id} missing ${key}`);
    }
    assert(Array.isArray(a.permissions), `agent ${id} permissions is not an array`);
  }
  assert(getAgentById("001").permissions.includes("read"), "001 must be read-only");
  assert(getAgentById("003").permissions.includes("switch_provider"), "003 must be able to switch provider");
  assert(getAgentById("004").permissions.includes("kick"), "004 must be able to KICK");
  assert(getAgentById("004").permissions.includes("ban"), "004 must be able to ban");
});

test("/api/admin/agent-roles exists with requireUser + ADMIN_EMAIL gate", () => {
  assert(server.includes('app.get("/api/admin/agent-roles", requireUser'), "missing /api/admin/agent-roles route");
  const block = server.slice(server.indexOf('app.get("/api/admin/agent-roles"'));
  assert(block.includes("!== ADMIN_EMAIL"), "agent-roles route is missing the ADMIN_EMAIL check");
  assert(block.includes("getAgents()"), "agent-roles does not read agents.js definitions");
});

test("/api/admin/agent-jobs uses agents.js and real event data only", () => {
  assert(server.includes('app.get("/api/admin/agent-jobs", requireUser'), "missing /api/admin/agent-jobs route");
  assert(server.includes("getAgents().map("), "agent-jobs does not build jobs from agents.js");
  assert(server.includes("getAgentEvents(80)"), "agent-jobs must read getAgentEvents(80)");
  assert(server.includes('"No activity yet"'), "agent-jobs is missing the no-activity fallback");
  assert(commandJs.includes("j.role"), "s-jobs does not display agent role");
  assert(commandJs.includes("j.permissions"), "s-jobs does not display agent permissions");
});

test("/api/admin/errors exists with requireUser + ADMIN_EMAIL gate", () => {
  assert(server.includes('app.get("/api/admin/errors", requireUser'), "missing /api/admin/errors route");
  const block = server.slice(server.indexOf('app.get("/api/admin/errors"'));
  assert(block.includes("!== ADMIN_EMAIL"), "errors route is missing the ADMIN_EMAIL check");
  assert(block.includes("getErrors(200)"), "errors route does not read the error ring buffer");
  assert(errorFeed.includes("MAX_ERRORS = 200"), "error feed is not capped at 200");
  assert(errorFeed.includes("console.error"), "logError does not mirror to console.error");
  assert(server.includes('process.on("uncaughtException"'), "uncaughtException is not wired");
  assert(server.includes('process.on("unhandledRejection"'), "unhandledRejection is not wired");
  assert(server.includes('logError("error", "scan"'), "scan handler errors are not wrapped");
});

test("/api/admin/intrusions exists with requireUser + ADMIN_EMAIL gate", () => {
  assert(server.includes('app.get("/api/admin/intrusions", requireUser'), "missing /api/admin/intrusions route");
  const block = server.slice(server.indexOf('app.get("/api/admin/intrusions"'));
  assert(block.includes("!== ADMIN_EMAIL"), "intrusions route is missing the ADMIN_EMAIL check");
  assert(block.includes("intrusions.getIntrusions(200)"), "intrusions route does not read the ring buffer");
  assert(intrusionFeed.includes("BANNED = new Set()"), "missing in-memory banned Set");
  assert(intrusionFeed.includes("AUTO_KICK_THRESHOLD = 3"), "auto-kick threshold must be 3");
  assert(server.includes('logAgentEvent(\n    "004"') || server.includes('logAgentEvent("004"'), "agent 004 events not wired");
  assert(server.includes('app.post("/api/scan"') || server.includes('"/api/scan"'), "missing /api/scan alias");
  assert(server.includes("scanBanCheck"), "banned users are not checked in the scan chain");
});

test("kick endpoint exists and gates admin email", () => {
  assert(server.includes('app.post("/api/admin/intrusions/:id/kick", requireUser'), "missing kick endpoint");
  const block = server.slice(server.indexOf('app.post("/api/admin/intrusions/:id/kick"'));
  assert(block.includes("!== ADMIN_EMAIL"), "kick endpoint is missing the ADMIN_EMAIL check");
  assert(block.includes("intrusions.kickIntrusion"), "kick endpoint does not ban the subject");
  assert(server.includes('app.post("/api/admin/intrusions/auto-kick", requireUser'), "missing auto-kick toggle endpoint");
});

test("s-errors and s-intrusions panels + nav links exist", () => {
  assert(admin.includes('class="command-panel" data-panel="s-errors"'), "missing s-errors panel");
  assert(admin.includes('class="command-panel" data-panel="s-intrusions"'), "missing s-intrusions panel");
  assert(admin.includes('id="errors-tbody"'), "missing error table");
  assert(admin.includes('id="s-errors-refresh"'), "missing errors Refresh button");
  assert(admin.includes('id="intrusions-tbody"'), "missing intrusions table");
  assert(admin.includes('id="s-intrusions-refresh"'), "missing intrusions Refresh button");
  assert(admin.includes('id="auto-kick-toggle"'), "missing Auto-kick toggle");
  assert(admin.includes('href="#s-errors" data-panel-link="s-errors"'), "missing Errors nav link");
  assert(admin.includes('href="#s-intrusions" data-panel-link="s-intrusions"'), "missing Intrusions nav link");
  assert(admin.includes('src="/admin-watch.js"'), "missing admin-watch.js script");
  assert(watchJs.includes('"/api/admin/errors"'), "controller does not fetch /api/admin/errors");
  assert(watchJs.includes('"/api/admin/intrusions"'), "controller does not fetch /api/admin/intrusions");
  assert(watchJs.includes("/kick"), "controller does not wire the KICK button");
});

const failed = tests.filter((t) => !t.ok);
for (const t of tests) {
  console.log(`${t.ok ? "ok  " : "FAIL"} ${t.name}${t.error ? ` — ${t.error}` : ""}`);
}
console.log(`\n${tests.length - failed.length}/${tests.length} passed`);
process.exit(failed.length ? 1 : 0);
