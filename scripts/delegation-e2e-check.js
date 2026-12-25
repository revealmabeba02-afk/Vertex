#!/usr/bin/env node
// End-to-end delegation test for the Vertex Agent Engine.

const assert = require("assert");
const path = require("path");
const root = path.join(__dirname, "..");

const engine = require(path.join(root, "server", "agentEngine"));
const connector = require(path.join(root, "server", "agentConnector"));

const tests = [];
function test(name, fn) {
  try { fn(); tests.push({ name, ok: true }); }
  catch (err) { tests.push({ name, ok: false, error: err.message }); }
}

// Setup: connect all agents
connector.connectAllAgents();

// 1. Basic delegation
test("001 delegates task to 002", () => {
  const result = engine.delegateTask("001", "002", {
    title: "Research competitor pricing",
    description: "Find competitor pricing for forex scanners",
    priority: "high"
  });
  assert(result.ok, "delegation must succeed: " + JSON.stringify(result));
  assert(result.task.assignedTo === "002", "must be assigned to 002");
  assert(result.task.createdBy === "001", "must be created by 001");
  assert(result.task.status === "assigned", "status must be assigned");
});

// 2. Target agent can see the task
test("002 can see delegated task in queue", () => {
  const queue = engine.getTaskQueue();
  const delegated = queue.find((t) => t.title === "Research competitor pricing");
  assert(delegated, "delegated task must be in queue");
  assert(delegated.assignedTo === "002", "must be assigned to 002");
});

// 3. Target agent completes the task
test("002 completes the delegated task", () => {
  const queue = engine.getTaskQueue();
  const task = queue.find((t) => t.title === "Research competitor pricing");
  assert(task, "task must exist");
  const result = engine.completeTask(task.id, { findings: "Competitor A charges $5/scan, Competitor B charges $3/scan" });
  assert(result.ok, "completion must succeed: " + JSON.stringify(result));
  assert(result.task.status === "completed", "status must be completed");
});

// 4. Result is in history
test("completed task appears in history", () => {
  const history = engine.getTaskHistory(10);
  const completed = history.find((t) => t.title === "Research competitor pricing");
  assert(completed, "completed task must be in history");
  assert(completed.status === "completed", "status must be completed");
  assert(completed.result.findings.includes("Competitor"), "result must be preserved");
});

// 5. Failed task with retry
test("failed task retries automatically", () => {
  const task = engine.createTask({ title: "Failing task", assignedTo: "003", maxRetries: 2 });
  engine.assignTask(task.id, "003");
  const result = engine.failTask(task.id, "Provider timeout");
  assert(result.ok, "fail must succeed");
  assert(result.willRetry === true, "should retry (retries < maxRetries)");
});

// 6. Failed task permanently fails after max retries
test("task permanently fails after max retries", () => {
  const task = engine.createTask({ title: "Permanently failing task", assignedTo: "003", maxRetries: 1 });
  engine.assignTask(task.id, "003");
  const result = engine.failTask(task.id, "Provider down");
  assert(result.ok, "fail must succeed");
  assert(result.willRetry === false, "should NOT retry (retries >= maxRetries)");
  assert(result.task.status === "failed", "status must be failed");
  assert(result.task.error === "Provider down", "error must be recorded");
});

// 7. Circular delegation prevention (004 cannot delegate — no read permission)
test("004 cannot delegate (no read permission)", () => {
  const result = engine.delegateTask("004", "001", { title: "Circular delegation attempt" });
  assert(result.error, "must be denied");
  assert(result.error.includes("cannot delegate"), "wrong error: " + result.error);
});

// 8. Unknown agent rejection
test("delegation to unknown agent fails", () => {
  const result = engine.delegateTask("001", "999", { title: "Bad target" });
  assert(result.error, "must fail");
  assert(result.error.includes("Unknown target agent"), "wrong error: " + result.error);
});

// 9. Delegation from unknown agent fails
test("delegation from unknown agent fails", () => {
  const result = engine.delegateTask("999", "001", { title: "Bad source" });
  assert(result.error, "must fail");
  assert(result.error.includes("Unknown source agent"), "wrong error: " + result.error);
});

// 10. Audit trail records delegation
test("delegation is recorded in audit log", () => {
  const audit = engine.getAuditLog(50);
  const delegation = audit.find((a) => a.action === "delegation");
  assert(delegation, "delegation must be in audit log");
  assert(delegation.actor === "001", "actor must be 001");
  assert(delegation.detail.includes("002"), "detail must mention target agent");
});

// 11. Permission guardian — sensitive actions
test("Permission guardian denies deploy for all agents", () => {
  for (const id of ["001", "002", "003", "004"]) {
    const result = engine.checkPermission(id, "deploy");
    assert(!result.allowed, "deploy must be denied for " + id);
  }
});

test("Permission guardian denies sql for all agents", () => {
  for (const id of ["001", "002", "003", "004"]) {
    const result = engine.checkPermission(id, "sql");
    assert(!result.allowed, "sql must be denied for " + id);
  }
});

test("Permission guardian denies payment for all agents", () => {
  for (const id of ["001", "002", "003", "004"]) {
    const result = engine.checkPermission(id, "payment");
    assert(!result.allowed, "payment must be denied for " + id);
  }
});

// 12. Verification engine
test("verifyResult validates non-empty field", () => {
  const result = engine.verifyResult({ name: "test" }, [{ type: "not_empty", field: "name" }]);
  assert(result.valid, "must be valid");
});

test("verifyResult rejects empty field", () => {
  const result = engine.verifyResult({ name: "" }, [{ type: "not_empty", field: "name" }]);
  assert(!result.valid, "must be invalid");
});

// 13. Performance metrics
test("perf metrics track successes and failures", () => {
  const metrics = engine.getPerfMetrics();
  // 002 completed the delegated task (success), 003 failed tasks (failure)
  assert(metrics["002"], "002 must have metrics (completed delegated task)");
  assert(metrics["002"].successes >= 1, "must track successes");
  assert(metrics["003"], "003 must have metrics (failed tasks)");
  assert(metrics["003"].failures >= 1, "must track failures");
});

// 14. Memory
test("shared memory stores and retrieves", () => {
  const mem = engine.addSharedMemory({ content: "delegation test memory", source: "test", tags: ["delegation"] });
  assert(mem.id, "must have id");
  const results = engine.searchSharedMemory("delegation");
  assert(results.length > 0, "must find by search");
});

test("agent memory is separated by agent", () => {
  engine.addAgentMemory("001", { content: "001 memory", source: "self" });
  engine.addAgentMemory("002", { content: "002 memory", source: "self" });
  const m1 = engine.getAgentMemory("001");
  const m2 = engine.getAgentMemory("002");
  assert(m1.some((m) => m.content === "001 memory"), "001 memory missing");
  assert(m2.some((m) => m.content === "002 memory"), "002 memory missing");
  assert(!m1.some((m) => m.content === "002 memory"), "001 should not have 002 memory");
});

// 15. Engine status
test("getEngineStatus returns complete status", () => {
  const status = engine.getEngineStatus();
  assert(typeof status.sharedMemory === "number", "sharedMemory must be number");
  assert(typeof status.taskQueue === "number", "taskQueue must be number");
  assert(typeof status.taskHistory === "number", "taskHistory must be number");
  assert(typeof status.auditLog === "number", "auditLog must be number");
  assert(status.timestamp, "must have timestamp");
});

// 16. Failure recovery
test("recoverFailedTasks returns array", () => {
  const recovered = engine.recoverFailedTasks();
  assert(Array.isArray(recovered), "must be array");
});

const failed = tests.filter((t) => !t.ok);
for (const t of tests) {
  console.log(`${t.ok ? "ok  " : "FAIL"} ${t.name}${t.error ? " — " + t.error : ""}`);
}
console.log(`\n${tests.length - failed.length}/${tests.length} passed`);
process.exit(failed.length ? 1 : 0);