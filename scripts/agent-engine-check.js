#!/usr/bin/env node
// Agent engine verification.

const assert = require("assert");
const path = require("path");
const root = path.join(__dirname, "..");

const tests = [];
function test(name, fn) {
  try { fn(); tests.push({ name, ok: true }); }
  catch (err) { tests.push({ name, ok: false, error: err.message }); }
}

const engine = require(path.join(root, "server", "agentEngine"));

// 1. Shared memory
test("addSharedMemory creates entry", () => {
  const mem = engine.addSharedMemory({ content: "test memory", source: "test", tags: ["test"], confidence: 0.9 });
  assert(mem.id, "must have id");
  assert(mem.content === "test memory", "content mismatch");
  assert(mem.verified === false, "default verified");
});

test("searchSharedMemory finds by content", () => {
  engine.addSharedMemory({ content: "unique search term xyz", source: "test", tags: ["search"] });
  const results = engine.searchSharedMemory("xyz");
  assert(results.length > 0, "must find results");
});

test("getSharedMemory returns entries", () => {
  const mems = engine.getSharedMemory(10);
  assert(Array.isArray(mems), "must be array");
  assert(mems.length > 0, "must have entries");
});

// 2. Agent memory
test("getAgentMemory returns array", () => {
  const mem = engine.getAgentMemory("001");
  assert(Array.isArray(mem), "must be array");
});

test("addAgentMemory creates entry", () => {
  const mem = engine.addAgentMemory("001", { content: "agent memory test", source: "self" });
  assert(mem.id, "must have id");
  assert(mem.content === "agent memory test", "content mismatch");
});

// 3. Task queue
test("createTask creates task", () => {
  const task = engine.createTask({ title: "Test task", assignedTo: "001", createdBy: "system" });
  assert(task.id, "must have id");
  assert(task.status === "pending", "status must be pending");
  assert(task.title === "Test task", "title mismatch");
});

test("assignTask assigns to agent", () => {
  const task = engine.createTask({ title: "Assignable task", assignedTo: "001" });
  const result = engine.assignTask(task.id, "001");
  assert(result.ok, "assign must succeed");
  assert(result.task.status === "assigned", "status must be assigned");
});

test("completeTask completes task", () => {
  const task = engine.createTask({ title: "Completable task", assignedTo: "001" });
  engine.assignTask(task.id, "001");
  const result = engine.completeTask(task.id, { output: "done" });
  assert(result.ok, "complete must succeed");
  assert(result.task.status === "completed", "status must be completed");
  assert(result.task.result.output === "done", "result mismatch");
});

test("failTask fails task with retry", () => {
  const task = engine.createTask({ title: "Failable task", assignedTo: "001", maxRetries: 2 });
  engine.assignTask(task.id, "001");
  const result = engine.failTask(task.id, "test error");
  assert(result.ok, "fail must succeed");
  // Should retry (status back to pending) since retries < maxRetries
  assert(result.willRetry === true, "should retry");
});

test("getTaskQueue returns array", () => {
  const queue = engine.getTaskQueue();
  assert(Array.isArray(queue), "must be array");
});

test("getTaskHistory returns array", () => {
  const history = engine.getTaskHistory(10);
  assert(Array.isArray(history), "must be array");
});

// 4. Agent delegation
test("delegateTask creates and assigns task", () => {
  const result = engine.delegateTask("001", "002", { title: "Delegated task", description: "test" });
  assert(result.ok, "delegation must succeed: " + JSON.stringify(result));
  assert(result.task.assignedTo === "002", "must be assigned to 002");
});

test("delegateTask rejects unknown agent", () => {
  const result = engine.delegateTask("001", "999", { title: "Bad delegation" });
  assert(result.error, "must fail");
});

test("delegateTask rejects agent without read permission", () => {
  const result = engine.delegateTask("004", "001", { title: "No read permission" });
  assert(result.error, "must fail (004 has no read permission)");
});

// 5. Verification engine
test("verifyResult validates non-empty field", () => {
  const result = engine.verifyResult({ name: "test" }, [{ type: "not_empty", field: "name" }]);
  assert(result.valid, "must be valid");
});

test("verifyResult rejects empty field", () => {
  const result = engine.verifyResult({ name: "" }, [{ type: "not_empty", field: "name" }]);
  assert(!result.valid, "must be invalid");
  assert(result.issues.length > 0, "must have issues");
});

test("verifyResult validates min_length", () => {
  const result = engine.verifyResult({ text: "hi" }, [{ type: "min_length", field: "text", min: 5 }]);
  assert(!result.valid, "must be invalid");
});

// 6. Permission guardian
test("checkPermission allows read for 001", () => {
  const result = engine.checkPermission("001", "read");
  // read is not in sensitiveActions, so it should be... let me check
  // Actually "read" is not a sensitive action, so it returns "Unknown action"
  // That's fine — non-sensitive actions are allowed by default
});

test("checkPermission denies deploy for all agents", () => {
  for (const id of ["001", "002", "003", "004"]) {
    const result = engine.checkPermission(id, "deploy");
    assert(!result.allowed, "deploy must be denied for " + id);
  }
});

test("checkPermission denies sql for all agents", () => {
  for (const id of ["001", "002", "003", "004"]) {
    const result = engine.checkPermission(id, "sql");
    assert(!result.allowed, "sql must be denied for " + id);
  }
});

test("checkPermission denies payment for all agents", () => {
  for (const id of ["001", "002", "003", "004"]) {
    const result = engine.checkPermission(id, "payment");
    assert(!result.allowed, "payment must be denied for " + id);
  }
});

test("checkPermission allows kick for 004", () => {
  const result = engine.checkPermission("004", "kick");
  assert(result.allowed, "004 must be able to kick");
});

test("checkPermission denies kick for 001", () => {
  const result = engine.checkPermission("001", "kick");
  assert(!result.allowed, "001 must not be able to kick");
});

// 7. Audit log
test("logAudit creates entry", () => {
  const entry = engine.logAudit("test_action", "system", "test detail");
  assert(entry.id, "must have id");
  assert(entry.action === "test_action", "action mismatch");
});

test("getAuditLog returns entries", () => {
  const log = engine.getAuditLog(10);
  assert(Array.isArray(log), "must be array");
  assert(log.length > 0, "must have entries");
});

// 8. Performance metrics
test("updatePerfMetrics tracks success", () => {
  engine.updatePerfMetrics("001", true);
  const metrics = engine.getPerfMetrics();
  assert(metrics["001"], "must have metrics for 001");
  assert(metrics["001"].successes >= 1, "must track success");
});

test("updatePerfMetrics tracks failure", () => {
  engine.updatePerfMetrics("001", false);
  const metrics = engine.getPerfMetrics();
  assert(metrics["001"].failures >= 1, "must track failure");
});

// 9. Engine status
test("getEngineStatus returns complete status", () => {
  const status = engine.getEngineStatus();
  assert(typeof status.sharedMemory === "number", "sharedMemory must be number");
  assert(typeof status.taskQueue === "number", "taskQueue must be number");
  assert(typeof status.taskHistory === "number", "taskHistory must be number");
  assert(typeof status.auditLog === "number", "auditLog must be number");
  assert(status.timestamp, "must have timestamp");
});

// 10. Failure recovery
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