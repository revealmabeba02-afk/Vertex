#!/usr/bin/env node
// One-go launch security checks for the completion branch.
// Offline only: no Supabase, provider, Render or customer call.

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const server = read("server/server.js");
const env = read("server/.env.example");
const billingSql = read("supabase/f19_billing_security.sql");
const billingTest = read("supabase/tests/f19_billing_security_test.sql");
const appJs = read("public/app.js");
const imageAnalysis = read("server/imageAnalysis.js");

const tests = [];
function test(name, fn) {
  try {
    fn();
    tests.push({ name, ok: true });
  } catch (err) {
    tests.push({ name, ok: false, error: err.message });
  }
}

function routeBlock(startMarker, endMarker) {
  const start = server.indexOf(startMarker);
  const end = server.indexOf(endMarker, start + 1);
  assert(start > -1, `missing route ${startMarker}`);
  assert(end > start, `missing end marker for ${startMarker}`);
  return server.slice(start, end);
}

test("auto-deploy requires explicit opt-in", () => {
  assert(server.includes('const AUTO_DEPLOY_ENABLED = (process.env.AUTO_DEPLOY_ENABLED || "false")'));
  assert(server.includes("if (!AUTO_DEPLOY_ENABLED || !RENDER_API_KEY"));
  assert(!server.includes("if (RENDER_API_KEY) {\n  setTimeout(autoUpgradeTick"));
  assert(env.includes("AUTO_DEPLOY_ENABLED=false"));
});

test("scheduled ops restarts require explicit opt-in", () => {
  assert(server.includes('const OPS_AUTO_RESTART_ENABLED ='));
  assert(server.includes("allowRestart: OPS_AUTO_RESTART_ENABLED"));
  assert(env.includes("OPS_AUTO_RESTART_ENABLED=false"));
});

test("credit, sale, order and ban mutations require the admin PIN", () => {
  for (const [start, end] of [
    ['app.post("/api/admin/credits/adjust"', 'app.post("/api/admin/users/ban"'],
    ['app.post("/api/admin/users/ban"', 'app.post("/api/admin/record-sale"'],
    ['app.post("/api/admin/record-sale"', 'app.post("/api/admin/orders/:id/mark-paid"'],
    ['app.post("/api/admin/orders/:id/mark-paid"', '// --- System health']
  ]) {
    const block = routeBlock(start, end);
    assert(block.includes("adminPinCookieIsValid(req.headers.cookie)"), `${start} lacks PIN`);
  }
});

test("Q2 customer sending and legacy RPCs remain retired", () => {
  assert(server.includes("Q2 auto-send is retired"));
  assert(server.includes("const Q2_AUTO_SEND_ENABLED = false"));
  assert(!server.includes("get_q2_autopilot"));
  assert(!server.includes("admin_set_q2_autopilot"));
  assert(!server.includes("admin_reply_support_message"));
});

test("refund mint path is closed and server uses the secret wrapper", () => {
  assert(billingSql.includes("refund_scan_secure"));
  assert(billingSql.includes("revoke all on function public.refund_scan(text)"));
  assert(billingSql.includes("revoke all on function public.refund_credit()"));
  assert(server.includes('"refund_scan_secure"'));
  assert(!server.includes('supabaseRpc("refund_scan"'));
  assert(billingTest.includes("wrong-secret"));
});

test("scan charging is fail-closed and not tied to Binance", () => {
  assert(server.includes("const BINANCE_READY = Boolean(BINANCE_API_KEY && BINANCE_API_SECRET)"));
  assert(server.includes("const CREDITS_READY = Boolean(CREDIT_FULFILL_SECRET)"));
  assert(!server.includes("CREDITS_READY && !isAdminRequest(req)"));
  assert(server.includes("if (!BINANCE_PAYMENTS_ENABLED || !BINANCE_READY || !CREDITS_READY || !SUPABASE_READY) return;"));
  assert(server.includes("if (!ISOLATED_TEST_MODE && BINANCE_PAYMENTS_ENABLED && BINANCE_READY && CREDITS_READY && SUPABASE_READY)"));
});

test("large admin uploads require the PIN before multer parses them", () => {
  assert(server.includes('app.post("/api/admin/videos/upload-raw", requireAdminPin, uploadRawVideo.single'));
  assert(server.includes('app.post("/api/admin/videos/generate", requireAdminPin, upload.single'));
  assert(server.includes('app.post("/api/admin/image-self-test", requireAdminPin, upload.single'));
});

test("Bearer auth regex recognizes a normal Authorization header", () => {
  // Regression: /^Bearer\\s+/ in a regex literal matches a literal backslash
  // followed by 's', not whitespace. That made requireUser reject every real
  // Bearer token with the generic login error.
  assert(!/Bearer\\\\s/.test(server), "double-escaped Bearer whitespace regex remains");
  const authHeader = "Bearer abc.def.ghi";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  assert(match && match[1] === "abc.def.ghi");
  assert(server.includes('const match = /^Bearer\\s+(.+)$/i.exec(req.headers.authorization || "");'));
  assert(server.includes('if (!/^Bearer\\s+(.+)$/i.test(req.headers.authorization || "")) return "anonymous";'));
});

test("image scan availability gate counts local Ollama vision", () => {
  assert(server.includes('const ollamaVisionEnabled = Boolean((process.env.OLLAMA_VISION_MODEL || "").trim());'));
  assert(server.includes("!GROQ_API_KEY && !ollamaVisionEnabled"));
  assert(!/if \(!OPENCODE_GO_API_KEY && !GEMINI_API_KEY && !ANTHROPIC_API_KEY && !GROQ_API_KEY\) \{/.test(server));
});

test("status chart-scanning check measures vision, not optional FX candles", () => {
  assert(server.includes("No chart vision provider configured"));
  assert(server.includes("Chart vision provider configured"));
  assert(!/if \(!FXSYNAPSE_API_KEY\) return \{ ok: false, detail: "FXSYNAPSE_API_KEY not configured\." \}/.test(server));
});

test("multer is on the patched 2.x line", () => {
  const pkg = JSON.parse(read("server/package.json"));
  assert(pkg.dependencies.multer.startsWith("^2."));
});

test("provider strings are escaped before HTML insertion", () => {
  assert(appJs.includes('<strong>${escapeHtmlClient(label)}</strong> ${escapeHtmlClient(text)}'));
});

test("image decoding has an explicit pixel limit and fails closed", () => {
  assert(imageAnalysis.includes("limitInputPixels: SHARP_INPUT_LIMIT"));
  assert(imageAnalysis.includes("could not be read as an image"));
  assert(!imageAnalysis.includes("using it as uploaded"));
});

const failed = tests.filter((t) => !t.ok);
for (const t of tests) {
  console.log(`${t.ok ? "ok  " : "FAIL"} ${t.name}${t.error ? ` — ${t.error}` : ""}`);
}
console.log(`\n${tests.length - failed.length}/${tests.length} passed`);
process.exit(failed.length ? 1 : 0);
