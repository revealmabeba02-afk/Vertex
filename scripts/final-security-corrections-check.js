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
const f18 = read("supabase/f18_q2_lockdown.sql");
const supportSql = read("supabase/support_setup.sql");
const f19 = read("supabase/f19_billing_security.sql");
const f20 = read("supabase/f20_final_security_corrections.sql");
const f21 = read("supabase/f21_final_blocker_corrections.sql");
const f19Test = read("supabase/tests/f19_billing_security_test.sql");
const f20Test = read("supabase/tests/f20_final_security_test.sql");
const f21Test = read("supabase/tests/f21_admin_read_test.sql");
const f22Test = read("supabase/tests/f22_scan_idempotency_test.sql");
const f22Removal = read("supabase/f22_whop_removal.sql");
const f23Test = read("supabase/tests/f23_whop_removal_test.sql");
const freeScans = read("supabase/free_scans.sql");
const credits = read("supabase/credits_setup.sql");
const userBans = read("supabase/user_bans.sql");
const agentMoney = read("supabase/agent_money.sql");
const manualSale = read("supabase/manual_sale_setup.sql");
const peach = read("supabase/peach_setup.sql");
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

test("secret checks fail closed when the config row is missing", () => {
  assert(f19.includes("billing_secret_ok(p_secret) is not true"));
  assert(f20.includes("billing_secret_ok(p_secret) is not true"));
  assert(f21.includes("admin_secure_ok(p_secret) is not true"));
  assert(supportSql.includes("support_secret_ok(p_secret) is not true"));
  assert(f18.includes("support_secret_ok(p_secret) is not true"));
});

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
  assert(f19.includes("refunded_at = now()"));
  assert(f19.includes("status = 'completed'"));
  assert(f19.includes("recover_orphaned_scan_charges"));
  assert(f19.includes("save_scan_result"));
  assert(f19.includes("get_scan_state"));
  assert(f19.includes("lease_until"));
  assert(server.includes("saveScanResult"));
  assert(server.includes("getScanState"));
  assert(server.includes("result.status === \"completed\""));
  assert(server.includes("code: \"scan_expired\""));
  assert(server.includes('"refund_scan_secure"'));
  assert(server.includes('"mark_scan_charge_completed"'));
  assert(server.includes('"recover_orphaned_scan_charges"'));
  assert(server.includes("scanChargeId"));
  assert(server.includes("job.scanChargeId"));
  assert(server.includes("scanRequestKey"));
  assert(server.includes("p_request_key"));
  assert(server.includes("p_owner_id"));
  assert(freeScans.includes("request_key"));
  assert(f19.includes("p_request_key"));
  assert(freeScans.includes("pg_advisory_xact_lock"));
  assert(f19.includes("pg_advisory_xact_lock"));
  assert(f19Test.includes("refunded_at"));
  assert(f19Test.includes("Charge not found"));
});

test("admin API has a global entry + PIN gate and read wrappers", () => {
  assert(server.includes('app.use("/api/admin"'));
  assert(server.includes('p === "/unlock"'));
  assert(server.includes('p === "/enter"'));
  assert(server.includes('p === "/youtube/callback"'));
  assert(server.includes("if (!adminEntryOpen(req))"));
  assert(server.includes("if (!adminPinCookieIsValid(req.headers.cookie))"));
  assert(env.includes("# [FEATURE] ADMIN_ENTRY_KEY=your-long-random-url-segment"));
  assert(env.includes("ADMIN_ENTRY_KEY="));
  assert(server.includes("adminReadRpc"));
  assert(server.includes("admin_list_users_secure"));
  assert(server.includes("admin_list_support_messages_secure"));
  assert(server.includes("admin_get_audit_log_secure"));
  assert(!server.includes('"admin_user_scan_counts"'));
  assert(server.includes("maintenance_unverified"));
  assert(admin.includes('id="maintenance-toggle-btn" class="ghost-btn" disabled'));
  assert(f21.includes("admin_secure_ok"));
  assert(f21.includes("admin_list_users_secure"));
  assert(f21.includes("revoke all on function public.admin_list_users()"));
  assert(f21.includes("admin_set_maintenance"));
  assert(f21.includes("'refund_scan'"));
  assert(f21.includes("'admin_mark_order_paid'"));
  assert(f21Test.includes("customer passed the secure admin users wrapper"));
  assert(f21Test.includes("client role can call retired"));
});

test("sensitive GET mutations are retired and Q3 is env-gated", () => {
  assert(server.includes('app.get("/api/admin/videos/demo-post", (req, res) => {'));
  assert(server.includes("This GET action is retired"));
  assert(!server.includes('app.post("/api/admin/pair-check"'));
  assert(!server.includes('app.get("/api/admin/pair-check"'));
  assert(server.includes('process.env.Q3_FEATURE_ENABLED || "true"'));
  assert(server.includes('app.post("/api/admin/q3"'));
  assert(server.includes("verifyScanToken"));
  assert(server.includes("q3RateLimited"));
  assert(admin.includes('id="q3-toggle"') && admin.includes("disabled"));
  assert(admin.includes('JSON.stringify({ enabled: !cur })'));
  assert(appJs.includes("escapeHtmlClient(ev.forecast"));
  assert(appJs.includes("escapeHtmlClient(ev.previous"));
  assert(f20.includes("q3_insight = false"));
  assert(f20.includes("revoke all on function public.admin_set_q3_insight(boolean)"));
});

test("payment safety defaults and amount checks are present", () => {
  assert(!server.toLowerCase().includes("whop"));
  assert(!env.toLowerCase().includes("whop"));
  assert(!server.includes("/api/webhooks/whop"));
  assert(!appJs.toLowerCase().includes("whop.com"));
  assert(server.includes("findRecentPendingOrder"));
  assert(server.includes("Peach payment amount mismatch"));
  assert(server.includes("idempotencyKey"));
  assert(server.includes("That sale reference was missing or invalid"));
  assert(!server.includes("${Date.now()}-${crypto.randomBytes(4).toString(\"hex\")}"));
  assert(server.includes("BINANCE_PAYMENTS_ENABLED"));
  assert(server.includes("create_credit_order_idempotent"));
  assert(server.includes("credit_order_by_email"));
  assert(credits.includes("create or replace function public.credit_order_by_email"));
  assert(manualSale.includes("credit_order_by_email"));
  assert(peach.includes("credit_order_by_email"));
  assert(!manualSale.includes("whop_credit_by_email"));
  assert(!peach.includes("whop_credit_by_email"));
  assert(!fs.existsSync(path.join(root, "supabase/whop_setup.sql")));
  assert(f22Removal.includes("drop function"));
  assert(f22Removal.includes("credit_order_by_email"));
  assert(f23Test.includes("whop_credit_by_email still exists"));
  assert(f21.includes("create_credit_order_idempotent"));
  assert(f21.includes("credit_orders_user_idempotency_idx"));
  assert(appJs.includes("getPaymentClaimKey"));
  assert(!server.includes('app.post("/api/analyze",'));
  assert(!appJs.includes('/api/analyze"'));
  assert(env.includes("BINANCE_PAYMENTS_ENABLED=false"));
  assert(!server.includes("res.status(200).json({ ok: true });\n\n  if (event?.type"));
});

test("migration prerequisites are documented and legacy secret grants are gone", () => {
  for (const item of [
    "feedback_setup.sql",
    "user_bans.sql",
    "low_credit_alert.sql",
    "agent_money.sql",
    "f20_final_security_corrections.sql",
    "f21_final_blocker_corrections.sql",
    "f22_scan_idempotency_test.sql",
    "f22_whop_removal.sql",
    "f23_whop_removal_test.sql"
  ]) {
    assert(orderDoc.includes(item), `missing ${item}`);
  }
  const orderSection = orderDoc.slice(orderDoc.indexOf("Fresh install"));
  assert(orderSection.indexOf("user_bans.sql") < orderSection.indexOf("free_scans.sql"));
  assert(orderSection.indexOf("low_credit_alert.sql") < orderSection.indexOf("free_scans.sql"));
  assert(f22Test.includes("f22-key-1"));
  assert(f22Test.includes("duplicate paid refund"));
  assert(f23Test.includes("historical whop-labelled order"));
  assert(agentMoney.includes("set admin_email = excluded.admin_email"));
  assert(!agentMoney.includes("set money_secret = excluded.money_secret"));
  assert(!credits.includes("PASTE_CREDIT_FULFILL_SECRET_HERE"));
  assert(f20Test.includes("admin_adjust_credits_secure"));
  assert(f20Test.includes("Order not found"));
});

const failed = tests.filter((t) => !t.ok);
for (const t of tests) {
  console.log(`${t.ok ? "ok  " : "FAIL"} ${t.name}${t.error ? ` — ${t.error}` : ""}`);
}
console.log(`\n${tests.length - failed.length}/${tests.length} passed`);
process.exit(failed.length ? 1 : 0);
