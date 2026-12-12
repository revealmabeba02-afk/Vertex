#!/usr/bin/env node
// Final security correction regression checks.
// Static/offline only: no database, provider, customer or credit call.

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const server = read("server/server.js");
const admin = read("pages/admin.html");
const appJs = read("public/app.js");
const env = read("server/.env.example");
const f19 = read("supabase/f19_billing_security.sql");
const f20 = read("supabase/f20_final_security_corrections.sql");
const f19Test = read("supabase/tests/f19_billing_security_test.sql");
const f20Test = read("supabase/tests/f20_final_security_test.sql");
const freeScans = read("supabase/free_scans.sql");
const credits = read("supabase/credits_setup.sql");
const userBans = read("supabase/user_bans.sql");
const agentMoney = read("supabase/agent_money.sql");
const whop = read("supabase/whop_setup.sql");
const orderDoc = read("supabase/FINAL_MIGRATION_ORDER.md");

const tests = [];
function test(name, fn) {
  try {
    fn();
    tests.push({ name, ok: true });
  } catch (err) {
    tests.push({ name, ok: false, error: err.message });
  }
}

test("financial admin mutations use server-secret wrappers", () => {
  assert(server.includes('"admin_mark_order_paid_secure"'));
  assert(server.includes('"admin_adjust_credits_secure"'));
  assert(server.includes('"admin_set_user_banned_secure"'));
  assert(!server.includes('supabaseRpc("admin_mark_order_paid"'));
  assert(!server.includes('supabaseRpc("admin_adjust_credits"'));
  assert(!server.includes('supabaseRpc("admin_set_user_banned"'));
  assert(f20.includes("admin_mark_order_paid_secure"));
  assert(f20.includes("admin_adjust_credits_secure"));
  assert(f20.includes("admin_set_user_banned_secure"));
  assert(f20.includes("revoke all on function public.admin_mark_order_paid(uuid)"));
  assert(f20.includes("revoke all on function public.admin_adjust_credits(text, int, text)"));
  assert(credits.includes("revoke all on function public.admin_mark_order_paid(uuid)"));
  assert(credits.includes("revoke all on function public.admin_adjust_credits(text, int, text)"));
  assert(userBans.includes("revoke all on function public.admin_set_user_banned(text, boolean, text)"));
});

test("refund path is per-charge and idempotent", () => {
  assert(freeScans.includes("scan_charge_log"));
  assert(freeScans.includes("charge_id"));
  assert(!freeScans.includes("grant execute on function public.refund_scan"));
  assert(credits.includes("revoke all on function public.refund_credit()"));
  assert(f19.includes("refund_scan_secure(\n  p_charge_id uuid,\n  p_user_id uuid,\n  p_secret text"));
  assert(f19.includes("status = 'refunded', refunded_at = now()"));
  assert(f19.includes("status = 'completed'"));
  assert(f19.includes("recover_orphaned_scan_charges"));
  assert(server.includes('"refund_scan_secure"'));
  assert(server.includes('"mark_scan_charge_completed"'));
  assert(server.includes('"recover_orphaned_scan_charges"'));
  assert(server.includes("scanChargeId"));
  assert(server.includes("job.scanChargeId"));
  assert(server.includes("scanRequestKey"));
  assert(server.includes("p_request_key"));
  assert(freeScans.includes("request_key"));
  assert(f19.includes("p_request_key"));
  assert(f19Test.includes("refunded_at"));
  assert(f19Test.includes("Charge not found"));
});

test("admin API has a global entry + PIN gate", () => {
  assert(server.includes('app.use("/api/admin"'));
  assert(server.includes('p === "/unlock"'));
  assert(server.includes('p === "/enter"'));
  assert(server.includes('p === "/youtube/callback"'));
  assert(server.includes("if (!adminEntryOpen(req))"));
  assert(server.includes("if (!adminPinCookieIsValid(req.headers.cookie))"));
  assert(env.includes("Do not leave this empty"));
  assert(env.includes("ADMIN_ENTRY_KEY="));
});

test("sensitive GET mutations are retired and Q3 cannot be enabled", () => {
  assert(server.includes('app.get("/api/admin/videos/demo-post", (req, res) => {'));
  assert(server.includes("This GET action is retired"));
  assert(server.includes('app.post("/api/admin/pair-check"'));
  assert(!server.includes('app.get("/api/admin/pair-check"'));
  assert(server.includes("const Q3_FEATURE_ENABLED = false"));
  assert(server.includes('return res.status(410).json({'));
  assert(server.includes("Q3 is disabled until ownership"));
  assert(admin.includes('id="q3-toggle"') && admin.includes("disabled"));
  assert(!admin.includes('body: JSON.stringify({ enabled: next })'));
  assert(appJs.includes("escapeHtmlClient(ev.forecast"));
  assert(appJs.includes("escapeHtmlClient(ev.previous"));
  assert(f20.includes("q3_insight = false"));
  assert(f20.includes("revoke all on function public.admin_set_q3_insight(boolean)"));
});

test("payment safety defaults and amount checks are present", () => {
  assert(server.includes("WHOP_AUTO_CREDIT_ENABLED"));
  assert(server.includes("BINANCE_PAYMENTS_ENABLED"));
  assert(server.includes("findRecentPendingOrder"));
  assert(server.includes("Peach payment amount mismatch"));
  assert(server.includes("idempotencyKey"));
  assert(env.includes("WHOP_AUTO_CREDIT_ENABLED=false"));
  assert(env.includes("BINANCE_PAYMENTS_ENABLED=false"));
  assert(!server.includes("res.status(200).json({ ok: true });\n\n  if (event?.type"));
});

test("migration prerequisites are documented and legacy secret grants are gone", () => {
  for (const item of [
    "feedback_setup.sql",
    "user_bans.sql",
    "low_credit_alert.sql",
    "agent_money.sql",
    "f20_final_security_corrections.sql"
  ]) {
    assert(orderDoc.includes(item), `missing ${item}`);
  }
  assert(agentMoney.includes("set admin_email = excluded.admin_email"));
  assert(!agentMoney.includes("set money_secret = excluded.money_secret"));
  assert(!credits.includes("PASTE_CREDIT_FULFILL_SECRET_HERE"));
  assert(!whop.includes("PASTE_CREDIT_FULFILL_SECRET_HERE"));
  assert(f20Test.includes("admin_adjust_credits_secure"));
  assert(f20Test.includes("Order not found"));
});

const failed = tests.filter((t) => !t.ok);
for (const t of tests) {
  console.log(`${t.ok ? "ok  " : "FAIL"} ${t.name}${t.error ? ` — ${t.error}` : ""}`);
}
console.log(`\n${tests.length - failed.length}/${tests.length} passed`);
process.exit(failed.length ? 1 : 0);
