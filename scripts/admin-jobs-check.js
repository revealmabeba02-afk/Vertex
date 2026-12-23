#!/usr/bin/env node
// Deep dashboard + agent jobs board regression check.
// Static/offline only: no database, provider, customer or credit call.

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const server = read("server/server.js") + "\n" + read("server/agentsRoutes.js");
const admin = read("pages/admin.html");
const commandJs = read("public/admin-command.js");
const agentEvents = read("server/agentEvents.js");
const agentDefs = read("server/agents.js");

const tests = [];
function test(name, fn) {
  try {
    fn();
    tests.push({ name, ok: true });
  } catch (err) {
    tests.push({ name, ok: false, error: err.message });
  }
}

test("/api/admin/agent-jobs exists with requireUser + ADMIN_EMAIL gate", () => {
  assert(server.includes('app.get("/api/admin/agent-jobs", requireUser'), "missing /api/admin/agent-jobs route");
  const block = server.slice(server.indexOf('app.get("/api/admin/agent-jobs"'));
  assert(block.includes("!== ADMIN_EMAIL"), "agent-jobs route is missing the ADMIN_EMAIL check");
  assert(block.includes("getAgentEvents(80)"), "agent-jobs does not read getAgentEvents(80)");
  assert(server.includes('"No activity yet"'), "agent-jobs is missing the no-activity fallback");
  // Schedules now live in server/agents.js; server.js builds nextRun from them.
  assert(agentDefs.includes("(schedule, not measured)") && server.includes("nextRun: a.schedule"), "nextRun is not clearly marked as a schedule");
});

test("/api/admin/agent-events exists with requireUser + ADMIN_EMAIL gate", () => {
  assert(server.includes('app.get("/api/admin/agent-events", requireUser'), "missing /api/admin/agent-events route");
  const block = server.slice(server.indexOf('app.get("/api/admin/agent-events"'));
  assert(block.includes("!== ADMIN_EMAIL"), "agent-events route is missing the ADMIN_EMAIL check");
  assert(block.includes("getAgentEvents(80)"), "agent-events does not use getAgentEvents(80)");
  assert(agentEvents.includes("return AGENT_EVENTS.slice(-n).reverse()"), "getAgentEvents must stay newest-first");
});

test("s-jobs panel exists in admin.html", () => {
  assert(admin.includes('class="command-panel" data-panel="s-jobs"'), "missing s-jobs panel");
  assert(admin.includes('id="jobs-list"'), "missing job board list");
  assert(admin.includes('id="jobs-events-list"'), "missing activity feed list");
  assert(admin.includes('id="s-jobs-refresh"'), "missing refresh button");
});

test("agent-jobs nav link exists in command-rail after Hunters and AIs", () => {
  const rail = admin.slice(admin.indexOf('<nav class="command-rail"'), admin.indexOf("</nav>"));
  const hunters = rail.indexOf('data-panel-link="s-hunters"');
  const jobs = rail.indexOf('href="#s-jobs" data-panel-link="s-jobs"');
  const approvals = rail.indexOf('data-panel-link="s-approvals"');
  assert(jobs !== -1, "missing Agent Jobs nav link");
  assert(rail.includes(">Agent Jobs</a>"), "nav link is not labelled Agent Jobs");
  assert(hunters !== -1 && jobs > hunters && jobs < approvals, "Agent Jobs link is not after Hunters & AIs");
});

test("admin controller fetches both new endpoints and wires last-activity ids", () => {
  assert(commandJs.includes('api("/api/admin/agent-jobs", auth)'), "controller does not fetch agent-jobs");
  assert(commandJs.includes('api("/api/admin/agent-events", auth)'), "controller does not fetch agent-events");
  for (const id of ["hl-001", "hl-002", "hl-003", "hl-004", "hl-q2", "hl-q3", "hl-p1"]) {
    assert(admin.includes(`id="${id}"`), `missing ${id} in s-hunters`);
    assert(commandJs.includes(`lastActivity("${id}", events`), `${id} is not wired to the events endpoint`);
  }
});

test("overview System deep view reads /api/health + /api/admin/agents", () => {
  assert(admin.includes('id="deep-uptime"'), "missing server uptime");
  assert(admin.includes('id="deep-node"'), "missing node version");
  assert(admin.includes('id="deep-memory"'), "missing memory");
  assert(admin.includes('id="deep-events"'), "missing event count");
  assert(admin.includes('id="deep-bridge"'), "missing bridge status");
  assert(admin.includes('id="deep-providers"'), "missing provider status");
  assert(admin.includes('id="deep-agent-strip"'), "missing agent-status strip");
  assert(commandJs.includes('api("/api/health")'), "controller does not fetch /api/health");
  assert(commandJs.includes('api("/api/admin/agents", auth)'), "controller does not fetch /api/admin/agents");
  assert(server.includes("nodeVersion: process.version"), "/api/health has no nodeVersion");
});

test("no Ola string remains in pages/admin.html", () => {
  assert(!/\bola\b/i.test(admin), "Ola found in pages/admin.html");
  assert(!admin.includes("Ola"), "Ola (capitalized) found in pages/admin.html");
});

const failed = tests.filter((t) => !t.ok);
for (const t of tests) {
  console.log(`${t.ok ? "ok  " : "FAIL"} ${t.name}${t.error ? ` — ${t.error}` : ""}`);
}
console.log(`\n${tests.length - failed.length}/${tests.length} passed`);
process.exit(failed.length ? 1 : 0);
