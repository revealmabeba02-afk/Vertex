#!/usr/bin/env node
// Agent scheduler verification.

const assert = require("assert");
const path = require("path");
const root = path.join(__dirname, "..");

const tests = [];
function test(name, fn) {
  try { fn(); tests.push({ name, ok: true }); }
  catch (err) { tests.push({ name, ok: false, error: err.message }); }
}

const scheduler = require(path.join(root, "server", "agentScheduler"));

test("scheduler exports required functions", () => {
  for (const fn of ["startSchedulers", "stopSchedulers", "runAgentManually", "getSchedulerStatus", "runOperatorHealthCheck", "runIntelBrief", "runWardenCheck", "runWatchmanCheck"]) {
    assert(typeof scheduler[fn] === "function", "missing: " + fn);
  }
});

test("getSchedulerStatus returns proper structure", () => {
  const s = scheduler.getSchedulerStatus();
  assert(typeof s.running === "boolean", "running must be boolean");
  assert(s.agents, "must have agents");
  assert(s.agents["001"], "must have 001");
  assert(s.agents["002"], "must have 002");
  assert(s.agents["003"], "must have 003");
  assert(s.agents["004"], "must have 004");
});

test("scheduler starts and stops cleanly", () => {
  scheduler.startSchedulers();
  const s1 = scheduler.getSchedulerStatus();
  assert(s1.running, "must be running");
  scheduler.stopSchedulers();
  const s2 = scheduler.getSchedulerStatus();
  assert(!s2.running, "must be stopped");
});

// Async tests
(async () => {
  const results = [];

  // Test manual agent run (001)
  try {
    const r = await scheduler.runAgentManually("001");
    assert(r.ok, "001 manual run must succeed: " + JSON.stringify(r));
    results.push({ name: "runAgentManually 001 succeeds", ok: true });
  } catch (e) { results.push({ name: "runAgentManually 001 succeeds", ok: false, error: e.message }); }

  // Test manual agent run (004)
  try {
    const r = await scheduler.runAgentManually("004");
    assert(r.ok, "004 manual run must succeed: " + JSON.stringify(r));
    results.push({ name: "runAgentManually 004 succeeds", ok: true });
  } catch (e) { results.push({ name: "runAgentManually 004 succeeds", ok: false, error: e.message }); }

  // Test unknown agent
  try {
    const r = await scheduler.runAgentManually("999");
    assert(r.error, "unknown agent must fail");
    results.push({ name: "runAgentManually unknown agent fails", ok: true });
  } catch (e) { results.push({ name: "runAgentManually unknown agent fails", ok: false, error: e.message }); }

  const syncTests = tests;
  const allTests = [...syncTests, ...results];
  const failed = allTests.filter((t) => !t.ok);
  for (const t of allTests) {
    console.log(`${t.ok ? "ok  " : "FAIL"} ${t.name}${t.error ? " — " + t.error : ""}`);
  }
  console.log(`\n${allTests.length - failed.length}/${allTests.length} passed`);
  process.exit(failed.length ? 1 : 0);
})();