// Own SMC engine checks: deterministic synthetic candle series with known
// structure. Proves swings/BOS/FVG/order-block/plan behaviour without any
// provider — and that ranging markets honestly produce no plan.

"use strict";

const { analyzeCandles } = require("../server/smcEngine");
const { mapFxSynapseToAnalysis } = require("../server/analysisMapper");

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed += 1; console.log("  ok  " + name); }
  else { failed += 1; console.log("FAIL  " + name + (extra ? " — " + extra : "")); }
}

function barsFromCloses(closes, t0) {
  let prev = closes[0] - 0.4;
  return closes.map((c, i) => {
    const wickHi = 0.5 + (((i * 37) % 10) / 100);
    const wickLo = 0.5 + (((i * 53) % 10) / 100);
    const b = { time: (t0 || 1700000000) + i * 3600, open: prev, high: Math.max(prev, c) + wickHi, low: Math.min(prev, c) - wickLo, close: c };
    prev = c;
    return b;
  });
}

// Uptrend: HH/HL stair-step with pullbacks.
const up = barsFromCloses([100, 102, 104, 102.5, 101.5, 104, 106, 108, 106.5, 105.5, 108, 110, 112, 110.5, 109.5, 112, 114, 116]);
// Downtrend mirror.
const down = barsFromCloses([116, 114, 112, 113.5, 114.5, 112, 110, 108, 109.5, 110.5, 108, 106, 104, 105.5, 106.5, 104, 102, 100]);
// Ranging oscillation.
const flat = barsFromCloses([100, 101, 100, 101, 100, 101, 100, 101, 100, 101, 100, 101, 100, 101, 100]);

const upRes = analyzeCandles(up);
check("uptrend classified", upRes.marketStructure === "uptrend", upRes.marketStructure);
check("uptrend has swing highs/lows", upRes.swings.highs.length >= 2 && upRes.swings.lows.length >= 2, JSON.stringify(upRes.swings).slice(0, 120));
check("uptrend plan ok long, stop below entry", upRes.plan.ok === true && upRes.plan.side === "long" && upRes.plan.stop < upRes.plan.entry, JSON.stringify(upRes.plan));
check("uptrend targets ascend above entry", upRes.plan.target1 > upRes.plan.entry && upRes.plan.target2 > upRes.plan.target1 && upRes.plan.target3 > upRes.plan.target2, JSON.stringify(upRes.plan));

const downRes = analyzeCandles(down);
check("downtrend classified + short plan", downRes.marketStructure === "downtrend" && downRes.plan.ok === true && downRes.plan.side === "short" && downRes.plan.stop > downRes.plan.entry, `${downRes.marketStructure} ${JSON.stringify(downRes.plan)}`);
check("downtrend targets descend below entry", downRes.plan.target1 < downRes.plan.entry && downRes.plan.target3 < downRes.plan.target1);

const flatRes = analyzeCandles(flat);
check("ranging -> no fabricated plan", flatRes.plan.ok === false && flatRes.plan.side === null, JSON.stringify(flatRes.plan));

// Explicit FVG: bar3 low above bar1 high.
const fvgBars = [
  { time: 1, open: 100, high: 101, low: 99, close: 100.5 },
  { time: 2, open: 100.5, high: 103, low: 100.2, close: 102.5 },
  { time: 3, open: 104, high: 106, low: 103.5, close: 105.5 },
  { time: 4, open: 105.5, high: 107, low: 105, close: 106.5 },
  { time: 5, open: 106.5, high: 108, low: 106, close: 107.5 },
  { time: 6, open: 107.5, high: 109, low: 107, close: 108.5 },
  { time: 7, open: 108.5, high: 110, low: 108, close: 109.5 },
  { time: 8, open: 109.5, high: 111, low: 109, close: 110.5 },
  { time: 9, open: 110.5, high: 112, low: 110, close: 111.5 },
  { time: 10, open: 111.5, high: 113, low: 111, close: 112.5 },
  { time: 11, open: 112.5, high: 114, low: 112, close: 113.5 },
  { time: 12, open: 113.5, high: 115, low: 113, close: 114.5 }
];
const fvgRes = analyzeCandles(fvgBars);
check("bullish FVG detected (gap 101 -> 103.5)", fvgRes.fvgs.some((f) => f.type === "bullish" && f.low === 101 && f.high === 103.5), JSON.stringify(fvgRes.fvgs));

// Insufficient data -> honest no-plan, no throw.
const few = analyzeCandles(barsFromCloses([100, 101, 102]));
check("insufficient candles -> ok:false plan, no invent", few.plan.ok === false && few.meta.engine === "vertex-own-smc");

// Mapper compatibility: own output feeds the existing analysis mapper.
try {
  const mapped = mapFxSynapseToAnalysis(upRes);
  check("mapper accepts own-SMC output (uptrend entries present)", Array.isArray(mapped.potential_entries) && mapped.potential_entries.length === 1 && mapped.potential_entries[0].type === "Long", JSON.stringify(mapped.potential_entries));
} catch (e) {
  check("mapper accepts own-SMC output (uptrend entries present)", false, e.message);
}

console.log(`\n${passed + failed} checks: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
