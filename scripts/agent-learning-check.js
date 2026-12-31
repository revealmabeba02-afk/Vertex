// Agent learning-loop checks: outcomes feed perf metrics, failures become
// LESSON memories, and the Operator planner reacts to measured track record.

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
  console.log("1. agent learning loop");
  connector.connectAllAgents();
  scheduler.startSchedulers();

  // Success feeds perf.
  const okRun = await scheduler.runAgentManually("001");
  check("001 manual success recorded", okRun && okRun.ok === true);
  let perf = engine.getPerfMetrics();
  check("001 perf counted a success", perf["001"] && perf["001"].successes >= 1 && perf["001"].successRate === 100, JSON.stringify(perf["001"]));

  // Sub-agent success feeds perf too.
  const q2 = await scheduler.runAgentManually("q2");
  perf = engine.getPerfMetrics();
  check("q2 role-tool success counted", q2 && q2.ok === true && perf["q2"] && perf["q2"].successes >= 1, JSON.stringify(perf["q2"]));

  // Partial (002 without providers in this bare process) counts as failure.
  const partial = await scheduler.runAgentManually("002");
  perf = engine.getPerfMetrics();
  check("002 partial counted as failure, not success", partial && partial.partial === true && perf["002"] && perf["002"].failures >= 1 && perf["002"].successes === 0, JSON.stringify(perf["002"]));

  // Retry-exhausted failure writes a LESSON memory.
  await scheduler.runScheduledWithRetry("004", "Learning seed", async () => { throw new Error("seeded learning failure"); });
  const mem004 = engine.getAgentMemory("004") || [];
  check("LESSON memory recorded after exhausted retries", mem004.some((m) => /LESSON after/.test(m.content || "")), mem004.slice(-2).map((m) => m.content).join(" | "));

  // Give 002 a weak track record (>=3 tasks, <50% success), then plan:
  await scheduler.runAgentManually("002");
  await scheduler.runAgentManually("002");
  const plan = scheduler.planDailyWork();
  check("planner reports weakest measured agent", plan.report.weakestAgent && plan.report.weakestAgent.agent === "002", JSON.stringify(plan.report.weakestAgent));
  const dels = engine.getDelegations(15);
  check("planner delegated low-success review", dels.some((d) => /Review low success rate: 002/.test(d.title)), JSON.stringify(dels.map((d) => d.title)));
  const mem001 = engine.getAgentMemory("001") || [];
  check("daily report memory names the weakest agent", mem001.some((m) => /weakest=002@/.test(m.content || "")), mem001.slice(-1).map((m) => m.content).join(""));

  scheduler.stopSchedulers();
  console.log(`\n${passed + failed} checks: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
