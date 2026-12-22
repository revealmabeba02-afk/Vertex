#!/usr/bin/env node
// F-18 Q2 messaging lockdown — offline regression checks.
//
// This test does not call Supabase, an AI provider, a customer record or
// production. It checks the pure policy plus the exact server, UI and SQL
// guards that must remain in place.

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { planSupportReply } = require("../server/supportReplyPolicy");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const server = read("server/server.js");
const admin = read("pages/admin.html");
const appjs = read("public/app.js");
const migration = read("supabase/f18_q2_lockdown.sql");
const supportSql = read("supabase/support_setup.sql");
const q2Sql = read("supabase/q2_autopilot.sql");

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

test("high-confidence support draft is never auto-sent", () => {
  assert.deepStrictEqual(planSupportReply({ result: high, autoSendEnabled: false }), {
    p_reply: null,
    p_suggestion: high.reply
  });
});

test("low-confidence support draft is never auto-sent", () => {
  assert.deepStrictEqual(planSupportReply({ result: low, autoSendEnabled: false }), {
    p_reply: null,
    p_suggestion: low.reply
  });
});

test("empty support result writes nothing", () => {
  assert.strictEqual(planSupportReply({ result: null, autoSendEnabled: false }), null);
  assert.strictEqual(planSupportReply({ result: { reply: "   " }, autoSendEnabled: false }), null);
});

test("server hard-disables Q2 auto-send", () => {
  assert(server.includes("const Q2_AUTO_SEND_ENABLED = false;"));
  assert(server.includes("planSupportReply({ result, autoSendEnabled: Q2_AUTO_SEND_ENABLED })"));
  assert(server.includes("if (!SUPPORT_FULFILL_SECRET) return;"));
  assert(!server.includes("const autoReply = confident ? result.reply"));
  assert(!server.includes("getQ2Autopilot()]"));
});

test("feedback route has no automatic Q2 acknowledgment", () => {
  assert(!server.includes("aiAcknowledgeFeedback"));
  assert(!server.includes("system_set_feedback_reply"));
  assert(!server.includes("FEEDBACK_AI_SYSTEM_PROMPT"));
});

test("manual support reply requires the admin PIN", () => {
  const start = server.indexOf('app.post("/api/admin/support/:id/reply"');
  const end = server.indexOf("// --- Feedback", start);
  assert(start > -1 && end > start, "support reply route not found");
  const route = server.slice(start, end);
  assert(route.includes("adminPinCookieIsValid(req.headers.cookie)"));
});

test("Q3 remains fail-closed when disabled", () => {
  assert(server.includes('if (!enabled) return res.status(403).json({ error: "This feature is currently off." });'));
});

test("Q2 admin UI no longer claims automatic replies", () => {
  assert(!admin.includes("replying to support on its own"));
  assert(admin.includes("Auto-send is disabled"));
  assert(admin.includes('id="q2-toggle"') && admin.includes("disabled"));
});

test("feedback UI no longer waits for an automatic Q2 reply", () => {
  assert(!appjs.includes("setTimeout(loadFeedbackHistory"));
  assert(appjs.includes("no automatic Q2 acknowledgment"));
});

test("migration never uses a literal secret", () => {
  assert(!migration.includes("PASTE_CREDIT_FULFILL_SECRET_HERE"));
  assert(!migration.includes("PASTE_SECRET_HERE"));
  assert(migration.includes("support_secret_ok"));
  assert(migration.includes("SUPPORT_FULFILL_SECRET"));
});

test("migration makes system_set_ai_reply suggestion-only", () => {
  assert(migration.includes("set ai_suggestion"));
  assert(!migration.includes("set reply = p_reply"));
  assert(!migration.includes("replied_by = 'ai'"));
});

test("migration blocks customer access to ai_suggestion", () => {
  assert(migration.includes("revoke select on public.support_messages from anon, authenticated"));
  assert(migration.includes("grant select (id, user_id, message, status, reply, replied_by, created_at, replied_at)"));
  assert(!migration.includes("grant select (id, user_id, message, status, reply, replied_by, created_at, replied_at, ai_suggestion)"));
});

test("migration revokes the feedback reply RPC if it exists", () => {
  assert(migration.includes("system_set_feedback_reply"));
  assert(migration.includes("revoke all on function public.system_set_feedback_reply"));
});

test("migration forces the legacy Q2 flag off", () => {
  assert(migration.includes("q2_autopilot = false"));
});

test("support_setup uses the safe secret check and suggestion-only write", () => {
  assert(!supportSql.includes("PASTE_CREDIT_FULFILL_SECRET_HERE"));
  assert(supportSql.includes("support_secret_ok(p_secret)"));
  assert(!supportSql.includes("set reply = p_reply"));
  assert(supportSql.includes("set ai_suggestion"));
});

test("Q2 SQL documentation says auto-send is retired", () => {
  assert(q2Sql.includes("auto-send"));
  assert(q2Sql.includes("retired"));
  assert(q2Sql.includes("private drafts"));
});

const failed = tests.filter((t) => !t.ok);
for (const t of tests) {
  console.log(`${t.ok ? "ok  " : "FAIL"} ${t.name}${t.error ? ` — ${t.error}` : ""}`);
}
console.log(`\n${tests.length - failed.length}/${tests.length} passed`);
process.exit(failed.length ? 1 : 0);
