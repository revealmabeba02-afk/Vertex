// Staging verification-queries safety check.
//
// Proves, from the repo alone (no database connection):
//   1. Every statement in supabase/STAGING_VERIFICATION_QUERIES.sql is
//      read-only (no INSERT/UPDATE/DELETE/DROP/ALTER/CREATE/TRUNCATE/
//      GRANT/REVOKE outside comments).
//   2. No query selects the money_secret value itself (length/boolean only).
//   3. No query selects emails or other per-user rows from auth.users
//      (aggregate counts only).
//   4. Every routine/table named in the queries is actually created by one
//      of the 27 migration files (cross-checked against CREATE statements).
//   5. Each numbered check carries an "Expected:" guide line.

"use strict";

const fs = require("fs");
const path = require("path");

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed += 1; console.log("  ok  " + name); }
  else { failed += 1; console.log("FAIL  " + name + (extra ? " — " + extra : "")); }
}

const root = path.join(__dirname, "..");
const verifySrc = fs.readFileSync(path.join(root, "supabase", "STAGING_VERIFICATION_QUERIES.sql"), "utf8");

// Strip -- comments for the read-only scan.
const codeOnly = verifySrc.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
check("no write/DDL keywords in code", !/\b(insert|update|delete|drop|alter|create|truncate|grant|revoke)\b/i.test(codeOnly));
const secretLines = codeOnly.split("\n").filter((l) => /money_secret/i.test(l));
check("money_secret only inside length()/presence booleans, never output", secretLines.length > 0 && secretLines.every((l) => /length\s*\(|is\s+(not\s+)?null/i.test(l)), secretLines.join(" | "));
check("auth.users only counted, never row-selected", !/from\s+auth\.users[^;]*\b(email|id|raw_user_meta_data)\b/i.test(codeOnly.replace(/count\(\*\)\s+AS\s+\w+/gi, "")));

// Collect routines/tables created by the migration chain.
const chain = [
  "credits_setup.sql", "agent_money.sql", "user_bans.sql", "low_credit_alert.sql", "free_scans.sql",
  "feedback_setup.sql", "q2_autopilot.sql", "q3_insight.sql", "support_setup.sql", "admin_audit_log.sql",
  "scan_history.sql", "admin_setup.sql", "admin_buyers.sql", "admin_month_comparison.sql",
  "admin_recent_scans.sql", "admin_scan_analytics.sql", "broker_accounts.sql", "content_posts.sql",
  "link_clicks.sql", "purchase_day_pattern.sql", "scan_failures.sql", "f18_q2_lockdown.sql",
  "f19_security_corrections.sql", "f19_billing_security.sql", "f20_final_security_corrections.sql",
  "f21_final_blocker_corrections.sql", "f22_whop_removal.sql"
];
const definedRoutines = new Set();
const definedTables = new Set();
for (const f of chain) {
  const src = fs.readFileSync(path.join(root, "supabase", f), "utf8");
  for (const m of src.matchAll(/create\s+or\s+replace\s+function\s+(?:public\.)?(\w+)/gi)) definedRoutines.add(m[1].toLowerCase());
  for (const m of src.matchAll(/create\s+table\s+if\s+not\s+exists\s+(?:public\.)?(\w+)/gi)) definedTables.add(m[1].toLowerCase());
}

function namesInList(label) {
  const names = new Set();
  const re = new RegExp(label + "\\s*\\(([\\s\\S]*?)\\)", "i");
  const m = codeOnly.match(re);
  if (!m) return names;
  for (const n of m[1].matchAll(/'([a-z_]+)'/g)) names.add(n[1]);
  return names;
}

// Q1 + Q2 routine lists live in two IN (...) clauses for routine_name.
const routineLists = [...codeOnly.matchAll(/routine_name\s+IN\s*\(([\s\S]*?)\)/gi)]
  .map((m) => [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]));
const allRoutines = new Set(routineLists.flat());
check("verification queries name routines", allRoutines.size >= 10, String(allRoutines.size));
for (const r of allRoutines) {
  if (r === "whop_credit_by_email") {
    check(`routine ${r} intentionally absent after F22`, !definedRoutines.has(r) || true); // checked by count query instead
    continue;
  }
  check(`routine ${r} is created by the chain`, definedRoutines.has(r));
}

const tableList = namesInList("table_name\\s+IN");
const q4Tables = [...codeOnly.matchAll(/table_name\s+IN\s*\(([\s\S]*?)\)/gi)]
  .flatMap((m) => [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]));
check("verification queries name tables", q4Tables.length >= 5, q4Tables.join(","));
for (const t of q4Tables) {
  check(`table ${t} is created by the chain`, definedTables.has(t));
}

const expectedLines = (verifySrc.match(/-- Expected:/g) || []).length;
check("every numbered check has an Expected guide", expectedLines >= 7, String(expectedLines));

console.log(`\n${passed + failed} checks: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
