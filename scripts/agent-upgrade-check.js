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
  const toWarden = dels.find((d) => d.from === "001" && d.to === "003");
  const toIntel = dels.find((d) => d.from === "001" && d.to === "002");
  check("Operator delegated failure investigation to Warden (003)", !!toWarden && /Investigate repeated failures/.test(toWarden.title), JSON.stringify(dels.map((d) => d.title)));
  check("Operator delegated funnel review to Intel (002)", !!toIntel && /growth funnel/i.test(toIntel.title), JSON.stringify(dels.map((d) => d.title)));
  check("delegations carry live task ids", !!(toWarden && toWarden.taskId && toIntel && toIntel.taskId));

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
