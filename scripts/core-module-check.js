#!/usr/bin/env node
// Phase 1 — Vertex Core modular architecture check.
// Verifies that all modules load correctly and export expected functions.

const assert = require("assert");
const path = require("path");
const root = path.join(__dirname, "..");

const tests = [];
function test(name, fn) {
  try { fn(); tests.push({ name, ok: true }); }
  catch (err) { tests.push({ name, ok: false, error: err.message }); }
}

// 1. Config module
test("config.js loads and exports required keys", () => {
  const config = require(path.join(root, "server", "config"));
  for (const key of ["ISOLATED_TEST_MODE", "SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_READY", "ADMIN_EMAIL", "PORT", "NODE_ENV"]) {
    assert(Object.prototype.hasOwnProperty.call(config, key), "missing config key: " + key);
  }
});

// 2. Auth middleware
test("middleware/auth.js loads and exports required functions", () => {
  const auth = require(path.join(root, "server", "middleware", "auth"));
  for (const fn of ["isAdminEmail", "requireUser", "adminEmailGate"]) {
    assert(typeof auth[fn] === "function", "missing auth function: " + fn);
  }
});

// 3. Logging middleware
test("middleware/logging.js loads and exports required functions", () => {
  const logging = require(path.join(root, "server", "middleware", "logging"));
  for (const fn of ["logError", "getErrors", "logAgentEvent", "getAgentEvents"]) {
    assert(typeof logging[fn] === "function", "missing logging function: " + fn);
  }
  assert(logging.intrusions, "missing intrusions module");
  assert(typeof logging.intrusions.recordIntrusion === "function", "missing recordIntrusion");
});

// 4. Agents module
test("modules/agents.js loads and exports required functions", () => {
  const agents = require(path.join(root, "server", "modules", "agents"));
  for (const fn of ["getAgents", "getAgentById", "logAgentEvent", "getAgentEvents"]) {
    assert(typeof agents[fn] === "function", "missing agents function: " + fn);
  }
  assert(typeof agents.registerRoutes === "function", "missing registerRoutes");
  const agentList = agents.getAgents();
  assert(Array.isArray(agentList), "getAgents must return array");
  assert(agentList.length === 9, "expected 9 agents, got " + agentList.length);
  // Verify the 4 main agents exist
  for (const id of ["001", "002", "003", "004"]) {
    const a = agents.getAgentById(id);
    assert(a, "missing agent " + id);
  }
});

// 5. Scan module
test("modules/scan.js loads and exports required functions", () => {
  const scan = require(path.join(root, "server", "modules", "scan"));
  for (const fn of ["analyzeChartImage", "prepareImage", "isValidTimeframe", "buildSystemPrompt", "buildUserPrompt"]) {
    assert(typeof scan[fn] === "function", "missing scan function: " + fn);
  }
});

// 6. Auth module
test("modules/auth.js loads and exports required functions", () => {
  const auth = require(path.join(root, "server", "modules", "auth"));
  for (const fn of ["requireUser", "adminEmailGate", "isAdminEmail", "getAuthMiddleware", "getAdminEmail", "isSupabaseReady"]) {
    assert(typeof auth[fn] === "function", "missing auth function: " + fn);
  }
});

// 7. Credits module
test("modules/credits.js loads and exports required functions", () => {
  const credits = require(path.join(root, "server", "modules", "credits"));
  for (const fn of ["isCreditsReady", "getCreditsStatus"]) {
    assert(typeof credits[fn] === "function", "missing credits function: " + fn);
  }
});

// 8. Content module
test("modules/content.js loads", () => {
  const content = require(path.join(root, "server", "modules", "content"));
  assert(content, "content module must load");
});

// 9. Notify module
test("modules/notify.js loads", () => {
  const notify = require(path.join(root, "server", "modules", "notify"));
  assert(notify, "notify module must load");
});

// 10. Watch module
test("modules/watch.js loads", () => {
  const watch = require(path.join(root, "server", "modules", "watch"));
  assert(watch, "watch module must load");
  assert(typeof watch.createWatcher === "function", "missing createWatcher");
});

// 11. Growth module
test("modules/growth.js loads", () => {
  const growth = require(path.join(root, "server", "modules", "growth"));
  assert(growth, "growth module must load");
  assert(typeof growth.createGrowthAgent === "function", "missing createGrowthAgent");
});

// 12. Health module
test("modules/health.js loads and exports getHealth", () => {
  const health = require(path.join(root, "server", "modules", "health"));
  assert(typeof health.getHealth === "function", "missing getHealth");
  const h = health.getHealth();
  assert(h.ok === true, "health must return ok");
  assert(h.nodeVersion, "health must include nodeVersion");
});

// 6. Core entry point
test("core.js loads without errors", () => {
  // Just require it — it should not throw
  const core = require(path.join(root, "server", "core"));
  assert(core, "core.js must export an Express app");
});

// 7. Config isolation
test("config.js respects VERTEX_ISOLATION", () => {
  // In non-isolated mode (default), ISOLATED_TEST_MODE should be false
  const config = require(path.join(root, "server", "config"));
  // Just verify the flag exists and is a boolean
  assert(typeof config.ISOLATED_TEST_MODE === "boolean", "ISOLATED_TEST_MODE must be boolean");
});

// 8. Error feed integration
test("errorFeed module loads via logging middleware", () => {
  const logging = require(path.join(root, "server", "middleware", "logging"));
  const entry = logging.logError("info", "test", "phase1 test message");
  assert(entry, "logError must return an entry");
  assert(entry.source === "test", "source mismatch");
  assert(entry.level === "info", "level mismatch");
  const errors = logging.getErrors(10);
  assert(Array.isArray(errors), "getErrors must return array");
});

// 9. Intrusions module
test("intrusions module loads via logging middleware", () => {
  const logging = require(path.join(root, "server", "middleware", "logging"));
  const info = logging.intrusions.recordIntrusion({ user: "test", ip: "127.0.0.1", route: "/test", reason: "test" });
  assert(info.entry, "recordIntrusion must return entry");
  assert(info.entry.id, "entry must have id");
  const list = logging.intrusions.getIntrusions(10);
  assert(Array.isArray(list), "getIntrusions must return array");
});

// 10. Agent events module
test("agentEvents module loads via logging middleware", () => {
  const logging = require(path.join(root, "server", "middleware", "logging"));
  logging.logAgentEvent("001", true, "phase1 test", 50);
  const events = logging.getAgentEvents(10);
  assert(Array.isArray(events), "getAgentEvents must return array");
  assert(events.length > 0, "must have at least one event");
  assert(events[0].agent === "001", "agent mismatch");
  assert(events[0].ms === 50, "ms mismatch");
});

const failed = tests.filter((t) => !t.ok);
for (const t of tests) {
  console.log(`${t.ok ? "ok  " : "FAIL"} ${t.name}${t.error ? " — " + t.error : ""}`);
}
console.log(`\n${tests.length - failed.length}/${tests.length} passed`);
process.exit(failed.length ? 1 : 0);