#!/usr/bin/env node
// PayPal-only payment wiring verification.
//
// Confirms that PayPal is the single customer-facing payment method and that
// Peach, Yoco, bank transfer and Binance Pay are disconnected in the live UI,
// public config and server gates. Read-only: boots an isolated server, makes
// local GET requests only, spends nothing.

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const server = read("server/server.js");
const appHtml = read("pages/app.html");
const appJs = read("public/app.js");
const appCss = read("public/style.css");
const payPage = read("customer/pages/pay.html");
const supportBrain = read("server/supportBrain.js");
const privacy = read("pages/privacy.html");
const terms = read("pages/terms.html");
const mentorship = read("pages/mentorship.html");

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("ok   " + name);
  } catch (err) {
    failed += 1;
    console.log("FAIL " + name + " — " + err.message);
  }
}

test("server enforces PayPal-only mode", () => {
  assert(server.includes("const PAYPAL_ONLY = true;"), "PAYPAL_ONLY must be on");
  assert(server.includes("const PAYPAL_READY = Boolean(PAYPAL_ME_HANDLE || Object.values(PAYPAL_CHECKOUT_LINKS).some(Boolean));"), "PAYPAL_READY must consider branded links");
  assert(server.includes("const BANK_TRANSFER_READY = !PAYPAL_ONLY && Boolean("), "bank transfer must be gated by PAYPAL_ONLY");
  assert(server.includes("const PEACH_READY = !PAYPAL_ONLY && Boolean("), "Peach must be gated by PAYPAL_ONLY");
  assert(server.includes("!PAYPAL_ONLY && (process.env.BINANCE_PAYMENTS_ENABLED"), "Binance poller must be gated by PAYPAL_ONLY");
  assert(server.includes('paypalPrimary: PAYPAL_ONLY'), "config must expose paypalPrimary");
  assert(server.includes('paymentMode: PAYPAL_ONLY ? "paypal" : "multi"'), "config must expose paymentMode");
  assert(server.includes("yoco: PAYPAL_ONLY ? {} : YOCO_CHECKOUT_LINKS"), "Yoco links must be empty in PayPal-only mode");
});

test("other payment routes are disconnected with 503 gates", () => {
  assert(server.includes('app.post("/api/webhooks/peach"'), "Peach webhook route must remain present but gated");
  assert(server.includes('error: "Peach Payments is disabled. PayPal is the only payment method."'), "Peach webhook must return a clear disabled error");
  assert(server.includes('error: "Card checkout is disabled. PayPal is the only payment method."'), "Peach link must return a clear disabled error");
  assert(server.includes('error: "Bank transfer is disabled. PayPal is the only payment method."'), "Bank claim must return a clear disabled error");
  assert(server.includes("if (PAYPAL_ONLY) return res.json({ configured: false, disabled: true });"), "Bank details must be hidden");
  assert(server.includes('app.post("/api/credits/paypal-claim"'), "PayPal claim route must remain");
  assert(!server.includes("Bank transfer is the main live path"), "Support prompt must no longer call bank transfer the main path");
});

test("credits tab offers only PayPal", () => {
  assert(appHtml.includes(">Pay $4.99 with PayPal</button>"), "Taster buy button must say PayPal");
  assert(appHtml.includes(">Pay $8.99 with PayPal</button>"), "Starter buy button must say PayPal");
  assert(appHtml.includes('id="paypal-panel"'), "PayPal panel must exist");
  assert(!appHtml.includes("bank-panel"), "bank panel must be removed");
  assert(!appHtml.includes("Bank transfer"), "no bank transfer button");
  assert(!appHtml.includes("bundle-card__bank"), "no bank button class");
  assert(!appHtml.includes("bundle-card__paypal"), "no secondary hidden PayPal buttons");
  assert(!appHtml.includes("custom-amount-card"), "retired custom amount card must be removed");
  assert(!appHtml.includes("Bank payments are checked"), "old bank disclaimer must be gone");
  assert(appHtml.includes("PayPal is the only payment method"), "disclaimer must say PayPal only");
});

test("dashboard has always-visible Buy credits buttons", () => {
  assert(appHtml.includes('id="credit-cta-mobile"'), "mobile top bar Buy credits button required");
  assert(appHtml.includes('id="credit-cta-sidebar"'), "desktop sidebar Buy credits button required");
  assert(appHtml.includes('id="credit-cta-scan"'), "scan panel Buy credits button required");
  assert(appHtml.includes('class="btn btn--primary mobile-topbar__cta credit-cta"'), "mobile CTA must be a primary button");
  assert(appHtml.includes('class="btn btn--primary credit-cta credit-cta--sidebar"'), "sidebar CTA must be a primary button");
  assert(appCss.includes(".credit-cta--sidebar"), "sidebar CTA CSS required");
  assert(appCss.includes(".mobile-topbar__actions"), "mobile top bar actions CSS required");
  assert(appCss.includes(".credit-cta[hidden]"), "owner hiding CSS required");
  assert(appJs.includes("function refreshCreditCtas"), "CTA state sync helper required");
  assert(appJs.includes("refreshCreditCtas(currentBalance, freeRemaining, unlimited);"), "refreshBalance must sync CTAs");
  assert(appJs.includes("refreshCreditCtas(0, 0, false);"), "paywall must update CTA wording");
  assert(appCss.includes(".scan-credit-cta"), "scan panel CTA CSS required");
});

test("dashboard shows a credit count and bar", () => {
  assert(appHtml.includes('id="credit-meter"'), "dashboard credit meter required");
  assert(appHtml.includes('id="credit-meter-free"'), "free scans count required");
  assert(appHtml.includes('id="credit-meter-balance"'), "paid credits count required");
  assert(appHtml.includes('id="credit-meter-fill"'), "credit progress bar fill required");
  assert(appHtml.includes('id="credit-meter-note"'), "credit meter note required");
  assert(appHtml.includes('id="mobile-credit-chip"'), "mobile top bar credit chip required");
  assert(appHtml.includes('id="mobile-credit-chip-text"'), "mobile credit chip text required");
  assert(appCss.includes(".credit-meter"), "credit meter CSS required");
  assert(appCss.includes(".mobile-credit-chip"), "mobile credit chip CSS required");
  assert(appJs.includes("function refreshCreditMeter"), "credit meter sync helper required");
  assert(appJs.includes("refreshCreditMeter(currentBalance, freeRemaining, unlimited);"), "refreshBalance must update the credit meter");
  assert(appJs.includes("refreshCreditMeter(0, 0, false);"), "paywall must reset the credit meter");
});

test("app.js only wires PayPal checkout", () => {
  assert(appJs.includes("openPaypalPanel"), "PayPal panel flow must exist");
  assert(appJs.includes('fetch("/api/credits/paypal-claim"'), "PayPal claim fetch must exist");
  assert(appJs.includes("getPaymentClaimKey"), "idempotency helper must remain");
  assert(!appJs.includes("openBankPanel"), "bank panel code must be removed");
  assert(!appJs.includes("openPeachCheckout"), "Peach checkout code must be removed");
  assert(!appJs.includes("peach-link"), "no Peach API calls");
  assert(!appJs.includes("bank-claim"), "no bank claim calls");
  assert(!appJs.includes("bank-details"), "no bank detail calls");
  assert(!appJs.includes("PEACH_ENABLED"), "no Peach flag");
  assert(!appJs.includes("BANK_TRANSFER_READY"), "no bank flag");
  assert(!appJs.includes("customAmount"), "retired custom amount code must be removed");
});

test("live /pay page is a real PayPal checkout, not a mock", () => {
  assert(!payPage.includes("Testing mode"), "/pay must not claim to be in testing mode");
  assert(!payPage.includes("No real payments"), "/pay must not say payments are disabled");
  assert(payPage.includes('data-buy="quick"'), "Taster buy button required");
  assert(payPage.includes('data-buy="starter"'), "Starter buy button required");
  assert(payPage.includes("Pay with PayPal"), "must offer PayPal");
  assert(payPage.includes('"/api/credits/paypal-claim"'), "must support I've paid claim");
  assert(payPage.includes('"/config.js"') && payPage.includes('"/auth-client.js"'), "must load server config and auth client");
  assert(!/Pro<\/div>|Trader<\/div>/.test(payPage), "no stale Pro/Trader packages on the live pay page");
});

test("support answers and legal pages describe PayPal as the only method", () => {
  assert(supportBrain.includes("PayPal is the only payment method"), "support brain must say PayPal only");
  assert(supportBrain.includes("Bank transfer is no longer available"), "support brain must retire bank transfer");
  assert(supportBrain.includes("paypal.me/jthanos"), "PayPal.Me destination must stay for support");
  assert(supportBrain.includes("PayPal.Me custom top-ups are handled manually"), "f19 required phrase must stay");
  assert(!privacy.includes("Binance Pay") && !privacy.includes("Yoco"), "privacy page must not list removed processors");
  assert(!terms.includes("Binance Pay"), "terms must not mention Binance Pay");
  assert(!mentorship.includes("Binance Pay or bank transfer"), "mentorship page must say PayPal");
});

(async () => {
  // Runtime smoke: boot isolated server on an ephemeral local port and check
  // the actual public config, /pay page and disabled Peach webhook.
  const port = 3981;
  const env = {
    ...process.env,
    VERTEX_ISOLATION: "1",
    WATCH_ENABLED: "false",
    OPS_AGENT_ENABLED: "false",
    DAILY_AGENT_ENABLED: "false",
    DAILY_REACH_ENABLED: "false",
    INBOX_POLL_MS: "0",
    PORT: String(port)
  };
  const child = spawn(process.execPath, ["server.js"], { cwd: path.join(root, "server"), env, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  child.stdout.on("data", (d) => { logs += d.toString(); });
  child.stderr.on("data", (d) => { logs += d.toString(); });

  const base = "http://127.0.0.1:" + port;
  let up = false;
  for (let i = 0; i < 60; i += 1) {
    try {
      const r = await fetch(base + "/config.js");
      if (r.ok) { up = true; break; }
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 250));
  }

  if (!up) {
    failed += 1;
    console.log("FAIL isolated server did not start on local test port");
    console.log(logs.split(/\r?\n/).slice(-12).join("\n"));
    try { child.kill(); } catch (_) {}
    console.log(`\n${passed}/${passed + failed} passed`);
    process.exit(1);
  }

  try {
    const cfgRes = await fetch(base + "/config.js");
    const cfgText = await cfgRes.text();
    const cfg = JSON.parse(cfgText.replace(/^window\.APP_CONFIG = /, "").replace(/;\s*$/, ""));
    test("runtime /config.js exposes PayPal checkout and disconnects others", () => {
      assert(cfg.paypalPrimary === true, "paypalPrimary must be true");
      assert(cfg.paymentMode === "paypal", "paymentMode must be paypal");
      assert(cfg.paypalEnabled === true, "PayPal must be enabled via branded links");
      assert(cfg.paypalCheckout && /^https:\/\/www\.paypal\.com\/ncp\/payment\//.test(cfg.paypalCheckout.quick || ""), "Taster branded PayPal link required");
      assert(/^https:\/\/www\.paypal\.com\/ncp\/payment\//.test(cfg.paypalCheckout.starter || ""), "Starter branded PayPal link required");
      assert(cfg.peachEnabled === false, "peachEnabled must be false");
      assert(cfg.bankTransferReady === false, "bankTransferReady must be false");
      assert(cfg.yoco && Object.keys(cfg.yoco).length === 0, "yoco links must be empty");
    });

    const payRes = await fetch(base + "/pay");
    const payHtml = await payRes.text();
    test("runtime /pay serves the PayPal checkout page", () => {
      assert(payRes.status === 200, "status 200");
      assert(payHtml.includes("Pay with PayPal"), "PayPal button text");
      assert(!payHtml.includes("Testing mode"), "no testing-mode mock text");
      assert(payHtml.includes('data-buy="quick"') && payHtml.includes('data-buy="starter"'), "both live bundles shown");
    });

    const webhookRes = await fetch(base + "/api/webhooks/peach", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    const webhookBody = await webhookRes.json().catch(() => ({}));
    test("runtime Peach webhook is disabled", () => {
      assert(webhookRes.status === 503, "expected 503, got " + webhookRes.status);
      assert(/disabled/i.test(webhookBody.error || ""), "expected disabled error, got " + JSON.stringify(webhookBody));
    });

    const paypalPanel = await fetch(base + "/app");
    const appHtmlServed = await paypalPanel.text();
    test("runtime /app serves the PayPal-only credits tab", () => {
      assert(appHtmlServed.includes("Pay $4.99 with PayPal"), "PayPal buy button served");
      assert(!appHtmlServed.includes("bank-panel"), "bank panel not served");
      assert(appHtmlServed.includes('id="credit-cta-mobile"'), "mobile Buy credits CTA served");
      assert(appHtmlServed.includes('id="credit-cta-sidebar"'), "sidebar Buy credits CTA served");
      assert(appHtmlServed.includes('id="credit-cta-scan"'), "scan panel Buy credits CTA served");
      assert(appHtmlServed.includes('id="credit-meter"'), "dashboard credit meter served");
      assert(appHtmlServed.includes('id="mobile-credit-chip"'), "mobile credit chip served");
    });
  } catch (err) {
    failed += 1;
    console.log("FAIL runtime checks — " + err.message);
  } finally {
    try { child.kill(); } catch (_) {}
  }

  console.log(`\n${passed}/${passed + failed} passed`);
  process.exit(failed ? 1 : 0);
})();
