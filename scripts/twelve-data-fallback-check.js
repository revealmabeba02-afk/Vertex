// TwelveData fallback checks: interval mapping, value mapping (ordering,
// bad-row filtering), key-gated inertness, and extractCandles compatibility.

"use strict";

delete process.env.TWELVEDATA_API_KEY;
const { intervalFor, mapTwelveDataValues, fetchTwelveDataCandles } = require("../server/twelveData");
const { extractCandles } = require("../server/analysisMapper");

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed += 1; console.log("  ok  " + name); }
  else { failed += 1; console.log("FAIL  " + name + (extra ? " — " + extra : "")); }
}

check("interval map M1/H1/H4/W1", intervalFor("M1") === "1min" && intervalFor("H1") === "1h" && intervalFor("H4") === "4h" && intervalFor("W1") === "1week");
check("unknown timeframe -> null", intervalFor("MN1") === null && intervalFor("") === null);

const bars = mapTwelveDataValues([
  { datetime: "2026-12-28 11:00:00", open: "1.10", high: "1.12", low: "1.09", close: "1.11" },
  { datetime: "2026-12-28 10:00:00", open: "1.08", high: "1.10", low: "1.07", close: "1.10" },
  { datetime: "not-a-date", open: "x", high: "1", low: "1", close: "1" },
  null
]);
check("newest-first input sorted ascending, bad rows dropped", bars.length === 2 && bars[0].close === 1.1 && bars[1].close === 1.11, JSON.stringify(bars));
check("times are epoch seconds", bars[0].time === Math.floor(Date.parse("2026-12-28 10:00:00") / 1000));

(async () => {
  // No key -> inert, no network call made.
  let called = false;
  const none = await fetchTwelveDataCandles("EUR/USD", "H1", async () => { called = true; return { ok: true, json: async () => ({}) }; });
  check("no API key -> null and no request", none === null && called === false);

  // With key (fake, stubbed fetch): maps through extractCandles shape.
  process.env.TWELVEDATA_API_KEY = "test-key";
  const stubFetch = async (url) => ({
    ok: true,
    json: async () => ({ status: "ok", values: [
      { datetime: "2026-12-28 11:00:00", open: "1.10", high: "1.12", low: "1.09", close: "1.11" },
      { datetime: "2026-12-28 10:00:00", open: "1.08", high: "1.10", low: "1.07", close: "1.10" }
    ] })
  });
  const fb = await fetchTwelveDataCandles("EUR/USD", "H1", stubFetch);
  check("stub fetch -> bars returned", fb && Array.isArray(fb.bars) && fb.bars.length === 2);
  const candles = extractCandles(fb);
  check("compatible with extractCandles (ascending, numeric)", candles.length === 2 && candles[0].time < candles[1].time && candles[0].close === 1.1, JSON.stringify(candles));
  delete process.env.TWELVEDATA_API_KEY;

  console.log(`\n${passed + failed} checks: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
