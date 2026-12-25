#!/usr/bin/env node
// Model provider adapter verification (without Ollama running).

const assert = require("assert");
const path = require("path");
const root = path.join(__dirname, "..");

const tests = [];
function test(name, fn) {
  try { fn(); tests.push({ name, ok: true }); }
  catch (err) { tests.push({ name, ok: false, error: err.message }); }
}

const mp = require(path.join(root, "server", "modelProvider"));

test("modelProvider exports required functions", () => {
  for (const fn of ["checkOllamaHealth", "callOllama", "hasOllama", "ollamaStatus"]) {
    assert(typeof mp[fn] === "function", "missing: " + fn);
  }
});

test("ollamaStatus returns proper structure", () => {
  const s = mp.ollamaStatus();
  assert(typeof s.enabled === "boolean", "enabled must be boolean");
  assert(typeof s.baseUrl === "string", "baseUrl must be string");
  assert(typeof s.model === "string", "model must be string");
  assert(typeof s.available === "boolean", "available must be boolean");
  assert(Array.isArray(s.models), "models must be array");
});

test("hasOllama returns boolean", () => {
  assert(typeof mp.hasOllama() === "boolean", "must be boolean");
});

// Async tests
(async () => {
  const results = [];
  // Health check (Ollama not running — should return unavailable)
  try {
    const h = await mp.checkOllamaHealth();
    assert(typeof h.available === "boolean", "available must be boolean");
    assert(Array.isArray(h.models), "models must be array");
    // Ollama is not installed, so available should be false
    results.push({ name: "checkOllamaHealth returns proper structure", ok: true });
  } catch (e) { results.push({ name: "checkOllamaHealth returns proper structure", ok: false, error: e.message }); }

  // callOllama should throw when Ollama unavailable
  try {
    await mp.callOllama({ messages: [{ role: "user", content: "test" }] });
    results.push({ name: "callOllama throws when unavailable", ok: false, error: "should have thrown" });
  } catch (e) {
    results.push({ name: "callOllama throws when unavailable", ok: true });
  }

  const syncTests = tests;
  const allTests = [...syncTests, ...results];
  const failed = allTests.filter((t) => !t.ok);
  for (const t of allTests) {
    console.log(`${t.ok ? "ok  " : "FAIL"} ${t.name}${t.error ? " — " + t.error : ""}`);
  }
  console.log(`\n${allTests.length - failed.length}/${allTests.length} passed`);
  process.exit(failed.length ? 1 : 0);
})();