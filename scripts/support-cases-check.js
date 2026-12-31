// Support case workflow checks (P3). Pure-module tests with stub messages:
// categorisation, state machine, history, refund guidance (recommendation
// only — movesMoney must stay false), and the volatile-store honesty flag.

"use strict";

const { categorize, refundGuidance, createCaseStore, buildCases, STATES } = require("../server/supportCases");

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed += 1; console.log("  ok  " + name); }
  else { failed += 1; console.log("FAIL  " + name + (extra ? " — " + extra : "")); }
}

check("categorise refund", categorize("I want a refund please").key === "refund");
check("categorise payment", categorize("I paid via PayPal but nothing happened").key === "payment");
check("categorise credits", categorize("My credits are missing from my balance").key === "credits");
check("categorise failed scan", categorize("My chart scan failed with an error").key === "failed_scan");
check("categorise login", categorize("I cannot log in, password rejected").key === "login");
check("categorise general", categorize("What pairs do you support?").key === "general");
check("refund wins over payment words", categorize("refund for my payment").key === "refund");

check("refund guidance requires owner + moves no money", (() => { const g = refundGuidance("refund"); return g && g.requiresOwnerApproval === true && g.movesMoney === false && g.steps.length >= 3; })());
check("payment guidance requires owner + moves no money", (() => { const g = refundGuidance("payment"); return g && g.requiresOwnerApproval === true && g.movesMoney === false; })());
check("general has no money guidance", refundGuidance("general") === null);

const store = createCaseStore();
check("store honestly volatile", store.persisted === false);

const msgs = [
  { id: "c1", message: "Please refund my last payment", email: "a@test", created_at: "2026-12-28T10:00:00Z", ai_suggestion: "Sorry about that, checking now." },
  { id: "c2", message: "My scan failed, no result", email: "b@test", created_at: "2026-12-28T11:00:00Z" },
  { id: "c3", message: "What pairs are supported?", email: "c@test", created_at: "2026-12-28T12:00:00Z", reply: "EURUSD, XAUUSD and more." }
];
let cases = buildCases(msgs, store);
check("buildCases: 3 cases", cases.length === 3);
check("c1 refund category + guidance + suggestion kept", cases[0].category.key === "refund" && !!cases[0].refundGuidance && cases[0].suggestedReply === "Sorry about that, checking now.");
check("c1 initial state new", cases[0].state === "new");
check("c3 with reply starts open", cases[2].state === "open");
check("history starts with created event", cases[0].history[0].event === "created");
check("ownerApprovalRequired flagged only where guidance exists", cases[0].ownerApprovalRequired === true && cases[1].ownerApprovalRequired === false);

const bad = store.setState("c1", "bogus-state");
check("invalid state rejected", !!bad.error);
const okState = store.setState("c1", "waiting_owner", "checking order");
check("valid transition recorded", okState.ok === true);
const rec = store.setRefundRecommendation("c1", "Verify order paid_at, then owner decides");
check("recommendation recorded, moves no money", rec.ok === true);

cases = buildCases(msgs, store);
check("state override survives rebuild (in-memory)", cases[0].state === "waiting_owner");
check("recommendation persisted in store view", cases[0].refundRecommendation && cases[0].refundRecommendation.movesMoney === false && cases[0].refundRecommendation.requiresOwnerApproval === true);
check("history grew with transition + recommendation", cases[0].history.length === 3, JSON.stringify(cases[0].history.map((h) => h.event)));
check("all states are from the declared set", STATES.join(",") === "new,open,waiting_customer,waiting_owner,resolved,closed");

console.log(`\n${passed + failed} checks: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
