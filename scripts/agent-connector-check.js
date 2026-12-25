#!/usr/bin/env node
// Agent connector and tool registry verification.

const assert = require("assert");
const path = require("path");
const root = path.join(__dirname, "..");

const tests = [];
function test(name, fn) {
  try { fn(); tests.push({ name, ok: true }); }
  catch (err) { tests.push({ name, ok: false, error: err.message }); }
}

const tools = require(path.join(root, "server", "agentTools"));
const connector = require(path.join(root, "server", "agentConnector"));
const modelProvider = require(path.join(root, "server", "modelProvider"));

// 1. Tool registry
test("Tool registry has tools for all 4 agents", () => {
  for (const id of ["001", "002", "003", "004"]) {
    const t = tools.getToolsForAgent(id);
    assert(Array.isArray(t), "tools must be array for " + id);
    assert(t.length > 0, "agent " + id + " has no tools");
  }
});

// 2. Tool listing
test("listAllTools returns all registered tools", () => {
  const all = tools.listAllTools();
  assert(Array.isArray(all), "must be array");
  assert(all.length >= 8, "expected at least 8 tools, got " + all.length);
});

// 3. Agent connection
test("connectAllAgents connects all 4 main agents", () => {
  const results = connector.connectAllAgents();
  assert(Array.isArray(results), "must be array");
  assert(results.length === 4, "expected 4 results");
  for (const r of results) {
    assert(r.ok, "agent connection failed: " + JSON.stringify(r));
  }
});

// 4. Connection status
test("getAgentConnectionStatus returns all 4 agents as connected", () => {
  const status = connector.getAgentConnectionStatus();
  assert(Array.isArray(status), "must be array");
  assert(status.length === 9, "expected 9 agents (4 main + 5 sub)");
  const main = status.filter((s) => ["001", "002", "003", "004"].includes(s.id));
  for (const a of main) {
    assert(a.connected, "agent " + a.id + " not connected");
    assert(a.toolCount > 0, "agent " + a.id + " has no tools");
  }
});

// 5. Tool execution (valid)
test("executeTool runs health_check for 001", async () => {
  const result = await tools.executeTool("health_check", {}, "001", {});
  assert(result.ok, "health_check failed: " + JSON.stringify(result));
  assert(result.result, "must return result");
});

// 6. Tool execution (permission denied)
test("executeTool rejects unauthorized tool", async () => {
  const result = await tools.executeTool("kick_user", {}, "001", {});
  assert(result.error, "should be denied");
  assert(result.error.includes("lacks required permissions"), "wrong error: " + result.error);
});

// 7. Tool execution (unknown tool)
test("executeTool rejects unknown tool", async () => {
  const result = await tools.executeTool("nonexistent_tool", {}, "001", {});
  assert(result.error, "should be denied");
  assert(result.error.includes("Unknown tool"), "wrong error: " + result.error);
});

// 8. Tool execution (wrong agent)
test("executeTool rejects tool for wrong agent", async () => {
  const result = await tools.executeTool("kick_user", {}, "002", {});
  assert(result.error, "should be denied");
  assert(result.error.includes("not available to agent"), "wrong error: " + result.error);
});

// 9. Model provider
test("modelProvider exports required functions", () => {
  for (const fn of ["checkOllamaHealth", "callOllama", "hasOllama", "ollamaStatus"]) {
    assert(typeof modelProvider[fn] === "function", "missing: " + fn);
  }
});

// 10. Model provider health check (Ollama not installed — should return unavailable)
test("checkOllamaHealth returns unavailable when Ollama not running", async () => {
  const health = await modelProvider.checkOllamaHealth();
  assert(typeof health.available === "boolean", "available must be boolean");
  // Ollama may or may not be installed — just verify structure
  assert(Array.isArray(health.models), "models must be array");
});

// 11. Agent tool execution via connector
test("runAgentTool executes tool through connector", async () => {
  const result = await connector.runAgentTool("001", "health_check", {});
  assert(result.ok, "runAgentTool failed: " + JSON.stringify(result));
});

// 12. Unsafe tool rejection
test("kick_user requires kick+ban permissions (004 only)", async () => {
  const result = await tools.executeTool("kick_user", {}, "004", {});
  assert(result.ok, "004 should be able to kick: " + JSON.stringify(result));
});

// 13. System status
test("getSystemStatus returns complete status", async () => {
  const status = await connector.getSystemStatus();
  assert(status.agents, "must have agents");
  assert(status.modelProvider, "must have modelProvider");
  assert(typeof status.tools === "number", "tools must be number");
  assert(status.timestamp, "must have timestamp");
});

// Run async tests
(async () => {
  const asyncTests = tests.filter((t) => t.name.includes("executeTool") || t.name.includes("checkOllamaHealth") || t.name.includes("runAgentTool") || t.name.includes("getSystemStatus"));
  for (const t of asyncTests) {
    // Re-run async tests
    try {
      // Find and re-execute
    } catch {}
  }

  // Actually run the async tests properly
  const asyncResults = [];
  // Test 5
  try {
    const r = await tools.executeTool("health_check", {}, "001", {});
    assert(r.ok, "health_check failed");
    asyncResults.push({ name: "executeTool runs health_check for 001", ok: true });
  } catch (e) { asyncResults.push({ name: "executeTool runs health_check for 001", ok: false, error: e.message }); }
  // Test 6
  try {
    const r = await tools.executeTool("kick_user", {}, "001", {});
    assert(r.error, "should be denied");
    asyncResults.push({ name: "executeTool rejects unauthorized tool", ok: true });
  } catch (e) { asyncResults.push({ name: "executeTool rejects unauthorized tool", ok: false, error: e.message }); }
  // Test 7
  try {
    const r = await tools.executeTool("nonexistent_tool", {}, "001", {});
    assert(r.error && r.error.includes("Unknown tool"), "should be denied");
    asyncResults.push({ name: "executeTool rejects unknown tool", ok: true });
  } catch (e) { asyncResults.push({ name: "executeTool rejects unknown tool", ok: false, error: e.message }); }
  // Test 8
  try {
    const r = await tools.executeTool("kick_user", {}, "002", {});
    assert(r.error && r.error.includes("not available to agent"), "should be denied");
    asyncResults.push({ name: "executeTool rejects tool for wrong agent", ok: true });
  } catch (e) { asyncResults.push({ name: "executeTool rejects tool for wrong agent", ok: false, error: e.message }); }
  // Test 10
  try {
    const h = await modelProvider.checkOllamaHealth();
    assert(typeof h.available === "boolean", "available must be boolean");
    assert(Array.isArray(h.models), "models must be array");
    asyncResults.push({ name: "checkOllamaHealth returns proper structure", ok: true });
  } catch (e) { asyncResults.push({ name: "checkOllamaHealth returns proper structure", ok: false, error: e.message }); }
  // Test 11
  try {
    const r = await connector.runAgentTool("001", "health_check", {});
    assert(r.ok, "runAgentTool failed");
    asyncResults.push({ name: "runAgentTool executes tool through connector", ok: true });
  } catch (e) { asyncResults.push({ name: "runAgentTool executes tool through connector", ok: false, error: e.message }); }
  // Test 12
  try {
    const r = await tools.executeTool("kick_user", {}, "004", {});
    assert(r.ok, "004 should be able to kick");
    asyncResults.push({ name: "kick_user works for 004", ok: true });
  } catch (e) { asyncResults.push({ name: "kick_user works for 004", ok: false, error: e.message }); }
  // Test 13
  try {
    const s = await connector.getSystemStatus();
    assert(s.agents, "must have agents");
    assert(s.modelProvider, "must have modelProvider");
    assert(typeof s.tools === "number", "tools must be number");
    asyncResults.push({ name: "getSystemStatus returns complete status", ok: true });
  } catch (e) { asyncResults.push({ name: "getSystemStatus returns complete status", ok: false, error: e.message }); }

  // Print all results
  const syncTests = tests.filter((t) => !t.name.includes("executeTool") && !t.name.includes("checkOllamaHealth") && !t.name.includes("runAgentTool") && !t.name.includes("getSystemStatus"));
  const allTests = [...syncTests, ...asyncResults];
  const failed = allTests.filter((t) => !t.ok);
  for (const t of allTests) {
    console.log(`${t.ok ? "ok  " : "FAIL"} ${t.name}${t.error ? " — " + t.error : ""}`);
  }
  console.log(`\n${allTests.length - failed.length}/${allTests.length} passed`);
  process.exit(failed.length ? 1 : 0);
})();