#!/usr/bin/env node
// Whop removal regression check.
// Static/offline only: no database, provider, customer or credit call.

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const exists = (p) => fs.existsSync(path.join(root, p));

const server = read("server/server.js");
const appJs = read("public/app.js");
const admin = read("pages/admin.html");
const env = read("server/.env.example");
const credits = read("supabase/credits_setup.sql");
const manualSale = read("supabase/manual_sale_setup.sql");
const peach = read("supabase/peach_setup.sql");
const removal = read("supabase/f22_whop_removal.sql");
const removalTest = read("supabase/tests/f23_whop_removal_test.sql");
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

test("active server integration is gone", () => {
  assert(!/whop/i.test(server), "server.js still mentions Whop");
  assert(!server.includes("/api/webhooks/whop"));
  assert(!server.includes("verifyWhopSignature"));
  assert(!server.includes("extractWhopPaymentFields"));
  assert(!server.includes("whop_credit_by_email"));
  assert(!server.includes("WHOP_"));
});

test("active client and environment references are gone", () => {
  assert(!/whop/i.test(appJs), "app.js still mentions Whop");
  assert(!/whop\.com/i.test(appJs));
  assert(!/whop/i.test(env), ".env.example still mentions Whop");
  assert(!/whop\.com/i.test(admin));
});

test("Whop setup and function are retired", () => {
  assert(!exists("supabase/whop_setup.sql"), "whop_setup.sql still exists");
  assert(removal.includes("drop function %s"));
  assert(removal.includes("whop_credit_by_email"));
  assert(removal.includes("credit_order_by_email"));
  assert(removalTest.includes("whop_credit_by_email still exists"));
  assert(!/create or replace function public\.whop_credit_by_email/i.test(credits));
});

test("remaining payment paths use the neutral function", () => {
  assert(credits.includes("create or replace function public.credit_order_by_email"));
  assert(manualSale.includes("public.credit_order_by_email"));
  assert(peach.includes("public.credit_order_by_email"));
  assert(!manualSale.includes("whop_credit_by_email"));
  assert(!peach.includes("whop_credit_by_email"));
  assert(orderDoc.includes("f22_whop_removal.sql"));
});

test("bank/PayPal and credit enforcement paths remain", () => {
  assert(server.includes('app.post("/api/credits/bank-claim"'));
  assert(server.includes('app.post("/api/credits/paypal-claim"'));
  assert(server.includes("createCreditOrder"));
  assert(server.includes("create_credit_order_idempotent"));
  assert(server.includes('"use_scan"'));
  assert(server.includes('"refund_scan_secure"'));
  assert(server.includes('"get_scan_state"'));
  assert(server.includes("credit_order_by_email"));
});

test("historical records are preserved and labelled", () => {
  assert(credits.includes("source values (including old rows labelled 'whop')"));
  assert(admin.includes('source === "whop" ? "Whop (retired)"'));
  assert(removal.includes("does not delete any historical credit_orders rows"));
  assert(removalTest.includes("historical whop-labelled order was removed or rewritten"));
});

// Inventory every tracked text file. Active surfaces must be clean; historical
// records, migration/test files and documentation are allowed to name Whop so
// the retirement is auditable.
const allowedHistorical = new Set([
  "README.md",
  "pages/admin.html",
  "supabase/admin_buyers.sql",
  "supabase/credits_setup.sql",
  "supabase/FINAL_MIGRATION_ORDER.md",
  "supabase/F19_SECRET_ROTATION.md",
  "supabase/f22_whop_removal.sql",
  "supabase/tests/f23_whop_removal_test.sql",
  "supabase/vertex-lockdown/06_f22_whop_removal.sql",
  // Migration docs that point at f22_whop_removal.sql by filename.
  "supabase/PASTE-1-admin-users.sql",
  "supabase/admin_user_enrichment.sql",
  // Isolation test/guard: names the WHOP_* env vars it proves are blocked.
  "scripts/isolation-test.js",
  "server/isolation.js",
  "scripts/agent-eval.js",
  "scripts/final-security-corrections-check.js",
  "scripts/whop-removal-check.js",
  "docs/SANDBOX_SETUP.md",
  // Staging/zero-budget/runbook docs name Whop only to record its removal.
  "docs/STAGING_NO_CARD_PLAN.md",
  "docs/ZERO_BUDGET_STACK.md",
  "docs/RUNBOOK.md",
  "scripts/staging-verification-check.js",
  "supabase/STAGING_VERIFICATION_QUERIES.sql",
  "docs/archive/SUPABASE_RESEARCH.md",  "docs/VERTEX_REBUILD_ARCHITECTURE.md",
  "supabase/VERTEX_ADDITIVE_UPGRADE.sql",
  "scripts/isolation-test.js",
  "server/isolation.js",
  "supabase/admin_user_enrichment.sql",
  "supabase/PASTE-1-admin-users.sql"
]);

const tracked = (() => {
  try {
    return execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
      .split(/\r?\n/)
      .filter(Boolean);
  } catch {
    const out = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".env") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else out.push(path.relative(root, full).replace(/\\/g, "/"));
      }
    };
    walk(root);
    return out;
  }
})();

const found = [];
for (const file of tracked) {
  if (file === "server/.env") continue;
  let text;
  try {
    text = read(file);
  } catch {
    continue;
  }
  if (/whop/i.test(text)) found.push(file);
}

const unexpected = found.filter((f) => !allowedHistorical.has(f));

test("inventory classifies remaining references as historical", () => {
  assert.deepStrictEqual(
    unexpected,
    [],
    `unexpected Whop references: ${unexpected.join(", ")}`
  );
  assert(found.every((f) => allowedHistorical.has(f)));
});

const failed = tests.filter((t) => !t.ok);
for (const t of tests) {
  console.log(`${t.ok ? "ok  " : "FAIL"} ${t.name}${t.error ? ` — ${t.error}` : ""}`);
}
console.log(`\nRemaining Whop references (historical only): ${found.length}`);
for (const f of found) console.log(`  - ${f}`);
console.log(`\n${tests.length - failed.length}/${tests.length} passed`);
process.exit(failed.length ? 1 : 0);
