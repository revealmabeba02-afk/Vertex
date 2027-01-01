#!/usr/bin/env node
// Offline scanner payload validation checks.
// No provider, database, customer or credit call is made.

const assert = require("assert");
const { mapFxSynapseToAnalysis } = require("../server/analysisMapper");
const { prepareImage, validateImageTradePlan } = require("../server/imageAnalysis");

const tests = [];
function test(name, fn) {
  try {
    const result = fn();
    if (result && typeof result.then === "function") {
      return result.then(
        () => tests.push({ name, ok: true }),
        (err) => tests.push({ name, ok: false, error: err.message })
      );
    }
    tests.push({ name, ok: true });
  } catch (err) {
    tests.push({ name, ok: false, error: err.message });
  }
}

async function main() {
  await test("incomplete plan.ok is rejected instead of becoming a fake trade", () => {
    assert.throws(() => mapFxSynapseToAnalysis({ plan: { ok: true } }), /incomplete/);
    assert.throws(
      () => mapFxSynapseToAnalysis({ plan: { ok: true, side: "sideways", entry: 1, stop: 0.9, target1: 1.2 } }),
      /incomplete/
    );
    assert.throws(
      () => mapFxSynapseToAnalysis({ plan: { ok: true, side: "buy", entry: 1, stop: 1, target1: 1.2 } }),
      /incomplete/
    );
  });

  test("a complete plan still maps to a trade", () => {
    const a = mapFxSynapseToAnalysis({
      symbol: "EURUSD",
      plan: { ok: true, side: "buy", entry: 1.1, stop: 1.09, target1: 1.12 }
    });
    assert.strictEqual(a.market_bias, "Bullish");
    assert.strictEqual(a.potential_entries[0].type, "Long");
    assert.strictEqual(a.potential_entries[0].entry_raw, 1.1);
  });

  test("a genuine no-trade plan still maps without entries", () => {
    const a = mapFxSynapseToAnalysis({ symbol: "EURUSD", plan: { ok: false, reason: "range" } });
    assert.deepStrictEqual(a.potential_entries, []);
    assert(a.notes.includes("No trade"));
  });

  await test("a non-image upload is rejected before charging", async () => {
    await assert.rejects(
      () => prepareImage(Buffer.from("not an image"), "image/png"),
      /could not be read as an image/
    );
  });

  await test("a valid image still passes preparation", async () => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nK0AAAAASUVORK5CYII=",
      "base64"
    );
    const out = await prepareImage(png, "image/png");
    assert(out.buffer.length > 0);
    assert(out.mimeType);
  });

  test("a correctly sided Long plan passes the safety check", () => {
    assert.doesNotThrow(() => validateImageTradePlan({
      potential_entries: [{ type: "Long", entry_zone: "100" }],
      stop_loss: { suggestion: "99" },
      take_profit: [{ target: "102" }]
    }));
  });

  test("a Long stop above entry is rejected instead of shown", () => {
    assert.throws(
      () => validateImageTradePlan({
        potential_entries: [{ type: "Long", entry_zone: "100" }],
        stop_loss: { suggestion: "101" },
        take_profit: [{ target: "102" }]
      }),
      /wrong side/
    );
  });

  test("the observed bad Short plan (stop below entry) is rejected", () => {
    assert.throws(
      () => validateImageTradePlan({
        potential_entries: [{ type: "Short", entry_zone: "50395.11" }],
        stop_loss: { suggestion: "50387.85" },
        take_profit: [{ target: "50380.59" }]
      }),
      /wrong side/
    );
  });

  test("a result without numeric entry/stop is not treated as a trade plan", () => {
    assert.doesNotThrow(() => validateImageTradePlan({
      potential_entries: [],
      stop_loss: { suggestion: "—" },
      take_profit: []
    }));
  });

  const failed = tests.filter((t) => !t.ok);
  for (const t of tests) {
    console.log(`${t.ok ? "ok  " : "FAIL"} ${t.name}${t.error ? ` — ${t.error}` : ""}`);
  }
  console.log(`\n${tests.length - failed.length}/${tests.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
