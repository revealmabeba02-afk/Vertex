// P1 database-persistence wiring checks: configurePersistence hydrates from
// stubbed RPCs, write-through calls carry the secret (asserted by presence,
// never printed), and the unconfigured engine stays memory-only (no fetch).

"use strict";

process.env.ISOLATED_TEST_MODE = "true";

const engine = require("../server/agentEngine");

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed += 1; console.log("  ok  " + name); }
  else { failed += 1; console.log("FAIL  " + name + (extra ? " — " + extra : "")); }
}

const calls = [];
global.fetch = async (url, opts) => {
  const fn = String(url).split("/rpc/").pop();
  const body = JSON.parse(opts.body || "{}");
  calls.push({ fn, body });
  const reply = (data) => ({ ok: true, status: 200, json: async () => data });
  if (fn === "agent_memory_list") return reply([
    { id: "mem-seed-1", scope: "shared", agent_id: null, source: "test", content: "seeded shared", tags: [], confidence: 0.9, verified: true, created_at: "2026-12-01T00:00:00Z" },
    { id: "amem-seed-1", scope: "agent", agent_id: "002", source: "test", content: "seeded intel note", tags: [], confidence: 0.5, verified: false, created_at: "2026-12-01T01:00:00Z" }
  ]);
  if (fn === "agent_task_list") return reply([
    { id: "task-seed-1", title: "Seeded task", description: "", status: "completed", priority: "normal", created_by: "001", assigned_to: "002", result_summary: "done", created_at: "2026-12-01T02:00:00Z", completed_at: "2026-12-01T03:00:00Z" },
    { id: "task-seed-2", title: "Seeded open task", description: "", status: "assigned", priority: "high", created_by: "001", assigned_to: "004", result_summary: null, created_at: "2026-12-01T04:00:00Z", completed_at: null }
  ]);
  if (fn === "agent_audit_list") return reply([
    { id: "audit-seed-1", action: "delegation", actor: "001", detail: "Delegated to 002: seeded", meta: { from: "001", to: "002", taskId: "task-seed-1" }, created_at: "2026-12-01T02:00:00Z" }
  ]);
  return reply(null);
};

(async () => {
  console.log("1. agent DB persistence wiring");

  // Unconfigured: no network calls at all.
  engine.addSharedMemory({ content: "memory-only note", source: "test" });
  check("unconfigured engine makes no RPC calls", calls.length === 0, String(calls.length));

  const cfg = await engine.configurePersistence({ url: "https://staging.example.co", anonKey: "anon-test", secret: "test-secret-value" });
  check("configurePersistence hydrates", cfg && cfg.ok === true, JSON.stringify(cfg));
  check("hydration counts reported", cfg.counts.memory === 2 && cfg.counts.tasks === 2 && cfg.counts.audit === 1, JSON.stringify(cfg.counts));
  check("shared memory hydrated", engine.getSharedMemory(5).some((m) => m.content === "seeded shared"));
  check("agent memory hydrated to 002", (engine.getAgentMemory("002") || []).some((m) => m.content === "seeded intel note"));
  check("completed seed task in history", engine.getTaskHistory(5).some((t) => t.id === "task-seed-1"));
  check("open seed task in queue", engine.getTaskQueue().some((t) => t.id === "task-seed-2"));
  const dels = engine.getDelegations(5);
  check("seeded delegation readable", dels.some((d) => d.taskId === "task-seed-1"));

  // Write-through: appends happen with secret present (asserted, not printed).
  const before = calls.length;
  engine.addSharedMemory({ content: "write-through note", source: "test" });
  engine.addAgentMemory("003", { content: "warden note", source: "test" });
  const t = engine.createTask({ title: "WT task", assignedTo: "002", createdBy: "001" });
  engine.assignTask(t.id, "002");
  engine.completeTask(t.id, "done");
  await new Promise((r) => setTimeout(r, 50));
  const fns = calls.slice(before).map((c) => c.fn);
  check("write-through: memory appends fired", fns.filter((f) => f === "agent_memory_append").length === 2, fns.join(","));
  check("write-through: task upserts fired", fns.filter((f) => f === "agent_task_upsert").length >= 3, fns.join(","));
  check("write-through: audit appends fired", fns.filter((f) => f === "agent_audit_append").length >= 3, fns.join(","));
  check("every write carried the configured secret", calls.slice(before).every((c) => c.body.p_secret === "test-secret-value"));
  check("hydration calls carried the secret too", calls.slice(0, before).every((c) => c.body.p_secret === "test-secret-value"));

  console.log(`\n${passed + failed} checks: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
