#!/usr/bin/env node
// Post-deploy verification for Vertex production (read-only, no account/money).
// Runs: auth-gate probe, school readiness sentinel, site link/asset crawl.
// Usage: node scripts/verify-deploy.js [baseUrl]

"use strict";

const { spawnSync } = require("child_process");
const path = require("path");

const BASE = (process.argv[2] || "https://vertex-9s4c.onrender.com").replace(/\/+$/, "");
const dir = __dirname;
const steps = [
  { name: "Auth gate probe", script: "verify-auth-gate.js", args: [BASE] },
  { name: "School readiness", script: "school-readiness-check.js", args: [] },
  { name: "Site link/asset crawl", script: "site-crawl.js", args: [BASE] }
];

let failed = 0;
for (const step of steps) {
  console.log(`\n=== ${step.name} ===`);
  const r = spawnSync(process.execPath, [path.join(dir, step.script), ...step.args], { stdio: "inherit" });
  if (r.status !== 0) {
    failed++;
    console.log(`STEP FAILED: ${step.name} (exit ${r.status})`);
  }
}
console.log(`\nDeploy verification: ${steps.length - failed}/${steps.length} steps ok`);
process.exit(failed ? 1 : 0);
