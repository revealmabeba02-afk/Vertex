#!/usr/bin/env node
// F-19 F-18 security corrections — offline regression checks.
//
// No Supabase, AI provider, customer record or provider call is used.

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { planSupportReply } = require("../server/supportReplyPolicy");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const server = read("server/server.js");
const admin = read("pages/admin.html");
const supportBrain = read("server/supportBrain.js");
const migration = read("supabase/f19_security_corrections.sql");
const audit = read("supabase/f19_catalog_audit.sql");
const supportSql = read("supabase/support_setup.sql");
const q2Sql = read("supabase/q2_autopilot.sql");
const sqlTest = read("supabase/tests/f19_security_corrections_test.sql");
const rotation = read("supabase/F19_SECRET_ROTATION.md");

const high = { confidence: "high", reply: "Use bank transfer." };
const low = { confidence: "low", reply: "I am not sure." };

const tests = [];
function test(name, fn) {
  try {
    fn();
    tests.push({ name, ok: true });
  } catch (err) {
    tests.push({ name, ok: false, error: err.message });
  }
}

test("support draft policy never auto-sends in containment mode", () => {
  assert.deepStrictEqual(planSupportReply({ result: high, autoSendEnabled: false }), {
    p_reply: null,
    p_suggestion: high.reply
  });
  assert.deepStrictEqual(planSupportReply({ result: low, autoSendEnabled: false }), {
    p_reply: null,
    p_suggestion: low.reply
  });
});

test("server sends only through the owner+secret function", () => {
  assert(server.includes('"admin_send_support_reply"'));
  assert(server.includes("p_secret: SUPPORT_FULFILL_SECRET"));
  assert(!server.includes('"admin_reply_support_message"'));
  assert(server.includes("if (!SUPPORT_FULFILL_SECRET)"));
});

test("legacy Q2 POST is not a write path", () => {
  assert(server.includes("Q2 auto-send is retired"));
  assert(server.includes("return res.status(410).json"));
  assert(server.includes("retired: true"));
  assert(!server.includes("getQ2Autopilot"));
  assert(!server.includes("admin_set_q2_autopilot"));
  assert(!server.includes("get_q2_autopilot"));
  const start = admin.indexOf("async function wireQ2Toggle");
  const end = admin.indexOf("async function wireQ2Insight", start);
  assert(start > -1 && end > start, "Q2 UI block not found");
  const q2Ui = admin.slice(start, end);
  assert(!q2Ui.includes('method: "POST"'));
  assert(!q2Ui.includes("enabled: next"));
});

test("Q3 remains fail-closed", () => {
  assert(server.includes('if (!enabled) return res.status(403).json({ error: "This feature is currently off." });'));
});

test("support facts are corrected", () => {
  assert(supportBrain.includes("PayPal.Me custom top-ups"));
  assert(supportBrain.includes("paypal.me/jthanos"));
  assert(supportBrain.includes("handled manually"));
  assert(!supportBrain.includes("tap “I've paid”"));
  assert(!supportBrain.includes("PayPal isn't live right now"));
  assert(server.includes("PayPal.Me top-ups are handled manually"));
  assert(server.includes("freeTrialScans: 2"));
  assert(!server.includes("freeTrialScans: 1"));
});

test("support_setup no longer creates the email-only send function", () => {
  assert(supportSql.includes("create or replace function public.admin_send_support_reply"));
  assert(supportSql.includes("support_secret_ok(p_secret)"));
  assert(supportSql.includes("create table if not exists public.support_config"));
  assert(!supportSql.includes("create or replace function public.admin_reply_support_message"));
});

test("F-19 secret rotation is documented", () => {
  assert(rotation.includes("support_config"));
  assert(rotation.includes("SUPPORT_FULFILL_SECRET"));
  assert(rotation.includes("Rotation"));
  assert(rotation.includes("Never restore"));
  assert(!rotation.includes("PASTE_SECRET"));
});

test("F-19 migration has catalog remediation and privilege hardening", () => {
  assert(migration.includes("support_security_audit"));
  assert(migration.includes("pg_get_functiondef"));
  assert(migration.includes("pg_trigger"));
  assert(migration.includes("pg_rewrite"));
  assert(migration.includes("pg_publication_tables"));
  assert(migration.includes("admin_send_support_reply"));
  assert(migration.includes("system_set_feedback_reply"));
  assert(migration.includes("admin_reply_support_message"));
  assert(migration.includes("drop function if exists public.admin_set_q2_autopilot"));
  assert(migration.includes("drop function if exists public.get_q2_autopilot"));
  assert(migration.includes("revoke all on public.support_messages from public, anon, authenticated"));
  assert(migration.includes("grant select (id, user_id, message, status, reply, replied_by, created_at, replied_at)"));
  assert(migration.includes("revoke select (ai_suggestion, email) on public.support_messages"));
  assert(migration.includes("revoke all on public.feedback_messages from public, anon, authenticated"));
  assert(migration.includes("non-public function touches customer-visible reply path"));
  assert(migration.includes("drop function if exists public.admin_set_q2_autopilot"));
});

test("F-19 migration has no literal secret", () => {
  assert(!migration.includes("PASTE_CREDIT_FULFILL_SECRET_HERE"));
  assert(!migration.includes("PASTE_SECRET_HERE"));
});

test("F-19 catalog audit is read-only in intent", () => {
  assert(audit.includes("read-only catalog audit"));
  assert(audit.includes("n.nspname not in ('pg_catalog', 'information_schema')"));
  assert(!/^\s*(delete|update|insert|drop|alter)\b/im.test(
    audit.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n")
  ));
});

test("F-19 SQL test covers direct RPC and grants", () => {
  assert(sqlTest.includes("admin_send_support_reply"));
  assert(sqlTest.includes("system_set_ai_reply"));
  assert(sqlTest.includes("has_column_privilege"));
  assert(sqlTest.includes("pg_publication_tables"));
  assert(sqlTest.includes("support_config"));
  assert(sqlTest.includes("wrong-secret"));
  assert(sqlTest.includes("f19-customer@example.invalid"));
  assert(sqlTest.includes("aclexplode"));
  assert(sqlTest.includes("legacy reply overload"));
  assert(sqlTest.includes("PUBLIC can select"));
});

test("Q2 SQL file is retired and creates no toggle RPC", () => {
  assert(q2Sql.includes("retired"));
  assert(!q2Sql.includes("create or replace function public.admin_set_q2_autopilot"));
  assert(!q2Sql.includes("create or replace function public.get_q2_autopilot"));
});

const failed = tests.filter((t) => !t.ok);
for (const t of tests) {
  console.log(`${t.ok ? "ok  " : "FAIL"} ${t.name}${t.error ? ` — ${t.error}` : ""}`);
}
console.log(`\n${tests.length - failed.length}/${tests.length} passed`);
process.exit(failed.length ? 1 : 0);
