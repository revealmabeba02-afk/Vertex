// Elite agent upgrade checks: Operator daily planner (real delegation,
// dedupe, daily report) built on the existing engine/scheduler.

"use strict";

process.env.ISOLATED_TEST_MODE = "true";
process.env.SCHEDULER_MAX_ATTEMPTS = "2";
process.env.SCHEDULER_RETRY_BASE_MS = "10";
process.env.SCHEDULER_RETRY_MAX_MS = "20";
process.env.SCHEDULER_JOB_TIMEOUT_MS = "2000";

const connector = require("../server/agentConnector");
const engine = require("../server/agentEngine");
const scheduler = require("../server/agentScheduler");

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed += 1; console.log("  ok  " + name); }
  else { failed += 1; console.log("FAIL  " + name + (extra ? " — " + extra : "")); }
}

(async () => {
  console.log("1. elite agent upgrade (planner, delegation, memory)");
  connector.connectAllAgents();
  scheduler.startSchedulers();

  // Seed duplicate memories for consolidation.
  engine.addAgentMemory("002", { content: "duplicate note", source: "test" });
  engine.addAgentMemory("002", { content: "duplicate note", source: "test" });
  engine.addAgentMemory("002", { content: "duplicate note", source: "test" });
  engine.addAgentMemory("002", { content: "unique note", source: "test" });

  // Seed a real failure for 004 through the retry wrapper.
  await scheduler.runScheduledWithRetry("004", "Seeded failure", async () => { throw new Error("seeded boom"); });

  const plan1 = scheduler.planDailyWork();
  check("plan runs and reports", plan1 && plan1.ok === true && plan1.report && plan1.report.date, JSON.stringify(plan1 && plan1.report));
  check("duplicates removed counted (2 dupes)", plan1.report.duplicatesRemoved >= 2, String(plan1.report.duplicatesRemoved));

  const dels = engine.getDelegations(10);
  const toWarden = dels.find((d) => d.from === "001" && d.to === "003" && /Investigate repeated failures/.test(d.title));
  const toIntel = dels.find((d) => d.from === "001" && d.to === "002");
  check("Operator delegated failure investigation to Warden (003)", !!toWarden && /Investigate repeated failures/.test(toWarden.title), JSON.stringify(dels.map((d) => d.title)));
  check("Operator delegated funnel review to Intel (002)", !!toIntel && /growth funnel/i.test(toIntel.title), JSON.stringify(dels.map((d) => d.title)));
  check("delegations carry live task ids", !!(toWarden && toWarden.taskId && toIntel && toIntel.taskId));

  // Team split: each agent owns its part of the daily review.
  const parts = scheduler.teamSplitParts();
  check("team split defines one part per relevant agent", parts.length === 4 && parts.map((p) => p.to).join(",") === "002,004,003,p1", parts.map((p) => p.to).join(","));
  check("plan delegated the Watchman health part", dels.some((d) => d.to === "004" && /service health/i.test(d.title)), JSON.stringify(dels.map((d) => d.to + ":" + d.title)));
  check("plan delegated the P1 digest part", dels.some((d) => d.to === "p1" && /digest/i.test(d.title)), JSON.stringify(dels.map((d) => d.to + ":" + d.title)));
  const split = scheduler.delegateSplit("Launch readiness review", [
    { to: "003", title: "check admin gates", description: "verify owner-only endpoints" },
    { to: "support", title: "review open cases", description: "summarise case states" }
  ]);
  check("delegateSplit creates one audited task per part", split.length === 2 && split[0].assignedTo === "003" && split[1].assignedTo === "support", JSON.stringify(split.map((t) => t.assignedTo)));

  const mem = engine.getAgentMemory("001") || [];
  check("daily report recorded in Operator memory", mem.some((m) => /Daily plan/.test(m.content || "")), mem.slice(-2).map((m) => m.content).join(" | "));

  // Idempotency: second plan same day must not duplicate the funnel task.
  const queueBefore = engine.getTaskQueue().length;
  const plan2 = scheduler.planDailyWork();
  const queueAfter = engine.getTaskQueue().length;
  check("second plan does not duplicate open funnel task", queueAfter === queueBefore, `before=${queueBefore} after=${queueAfter} created=${plan2.created.length}`);

  // Memory actually deduped.
  const intelMem = engine.getAgentMemory("002") || [];
  const dupCount = intelMem.filter((m) => m.content === "duplicate note").length;
  check("duplicate memories collapsed to one", dupCount === 1, String(dupCount));

  scheduler.stopSchedulers();
  console.log(`\n${passed + failed} checks: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
