// Local-persistence checks for the opt-in dev store (AGENT_EVENTS_PERSIST=local).
// Proves: (1) support cases survive a simulated restart when a persist file
// is configured, (2) scheduler pause state survives a real process restart
// via a child process, (3) defaults stay honestly volatile (persisted:false).

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed += 1; console.log("  ok  " + name); }
  else { failed += 1; console.log("FAIL  " + name + (extra ? " — " + extra : "")); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vx-persist-"));
const casesFile = path.join(tmp, "cases.json");

// 1. Support cases survive a simulated restart (new store, same file).
{
  const { createCaseStore, buildCases } = require("../server/supportCases");
  const s1 = createCaseStore({ persistFile: casesFile });
  check("persisted flag true with file", s1.persisted === true);
  s1.setState("case-1", "waiting_owner", "checking order");
  s1.setRefundRecommendation("case-1", "Verify paid_at first");
  const s2 = createCaseStore({ persistFile: casesFile });
  const built = buildCases([{ id: "case-1", message: "refund please", created_at: "2026-12-28T10:00:00Z" }], s2);
  check("state survives restart", built[0].state === "waiting_owner", built[0].state);
  check("recommendation survives restart", built[0].refundRecommendation && built[0].refundRecommendation.movesMoney === false);
  check("history survives restart", built[0].history.length === 3, JSON.stringify(built[0].history.map((h) => h.event)));
}

// 2. Default store stays volatile.
{
  const { createCaseStore } = require("../server/supportCases");
  const s = createCaseStore();
  check("default store volatile (persisted=false)", s.persisted === false);
}

// 3. Scheduler pause survives a real process restart (child processes).
{
  const pauseFile = path.join(tmp, "pauses.json");
  const env = { ...process.env, ISOLATED_TEST_MODE: "true", AGENT_EVENTS_PERSIST: "local", AGENT_SCHEDULER_PERSIST_FILE: pauseFile };
  const root = path.join(__dirname, "..");
  const child = (code) => execFileSync(process.execPath, ["-e", code], { cwd: root, env, encoding: "utf8", timeout: 30000 });
  child("const c=require('./server/agentConnector'); c.connectAllAgents(); const s=require('./server/agentScheduler'); const r=s.pauseAgent('001'); if(!r.ok){console.error(JSON.stringify(r));process.exit(1);} ");
  const out = child("const s=require('./server/agentScheduler'); const st=s.getSchedulerStatus(); console.log(JSON.stringify({persisted:st.pausePersisted,paused:st.paused}));");
  const parsed = JSON.parse(out.trim().split("\n").filter(Boolean).pop());
  check("pause persisted flag true in child", parsed.persisted === true, JSON.stringify(parsed));
  check("001 pause survived process restart", parsed.paused.includes("001"), JSON.stringify(parsed));
  // Cleanup: resume so no state leaks into later runs sharing the tmp file (unique per run anyway).
  check("pause file exists on disk", fs.existsSync(pauseFile));
}

console.log(`\n${passed + failed} checks: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
