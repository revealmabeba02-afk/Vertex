// Vertex own SMC engine — zero-budget FXSynapse replacement for candles.
//
// Pure functions over real bars ({time, open, high, low, close} ascending,
// e.g. from the TwelveData fallback). Produces an FXSynapse-shaped result
// ({bars, digits, marketStructure, plan, orderBlocks, fvgs, swings, breaks,
// sweeps, equalLevels}) that analysisMapper.mapFxSynapseToAnalysis already
// understands, so the watcher and result rendering work unchanged when
// FXSynapse credits/key are unavailable. Rule-based and deterministic:
// swings (2-bar fractals), BOS/CHoCH breaks, fair value gaps, order blocks
// at breaks, liquidity sweeps, equal levels, and a levels-based plan.
// Ranging markets honestly produce no plan (ok:false), never a forced call.

"use strict";

function decimalsOf(price) {
  if (!Number.isFinite(price)) return 2;
  const s = String(price);
  const dot = s.indexOf(".");
  return dot >= 0 ? Math.min(6, s.length - dot - 1) : 0;
}

function findSwings(bars, n) {
  const highs = [];
  const lows = [];
  const k = n || 2;
  for (let i = k; i < bars.length - k; i += 1) {
    let isHigh = true;
    let isLow = true;
    for (let j = 1; j <= k; j += 1) {
      if (bars[i].high <= bars[i - j].high || bars[i].high <= bars[i + j].high) isHigh = false;
      if (bars[i].low >= bars[i - j].low || bars[i].low >= bars[i + j].low) isLow = false;
    }
    if (isHigh) highs.push({ index: i, price: bars[i].high, time: bars[i].time });
    if (isLow) lows.push({ index: i, price: bars[i].low, time: bars[i].time });
  }
  return { highs, lows };
}

function classifyStructure(swings) {
  const h = swings.highs;
  const l = swings.lows;
  const hh = h.length >= 2 && h[h.length - 1].price > h[h.length - 2].price;
  const hl = l.length >= 2 && l[l.length - 1].price > l[l.length - 2].price;
  const ll = h.length >= 2 && h[h.length - 1].price < h[h.length - 2].price;
  const lh = l.length >= 2 && l[l.length - 1].price < l[l.length - 2].price;
  if (hh && hl) return "uptrend";
  if (ll && lh) return "downtrend";
  return "ranging";
}

function findBreaks(bars, swings) {
  const breaks = [];
  const lastHighBefore = (idx) => {
    let best = null;
    for (const s of swings.highs) { if (s.index < idx) best = s; else break; }
    return best;
  };
  const lastLowBefore = (idx) => {
    let best = null;
    for (const s of swings.lows) { if (s.index < idx) best = s; else break; }
    return best;
  };
  let trend = classifyStructure(swings);
  for (let i = 1; i < bars.length; i += 1) {
    const hi = lastHighBefore(i);
    if (hi && bars[i].close > hi.price) {
      breaks.push({ type: trend === "downtrend" ? "CHoCH" : "BOS", direction: "up", price: hi.price, index: i, time: bars[i].time });
      trend = "uptrend";
      continue;
    }
    const lo = lastLowBefore(i);
    if (lo && bars[i].close < lo.price) {
      breaks.push({ type: trend === "uptrend" ? "CHoCH" : "BOS", direction: "down", price: lo.price, index: i, time: bars[i].time });
      trend = "downtrend";
    }
  }
  return { breaks, finalTrend: trend };
}

function findFvgs(bars) {
  const fvgs = [];
  for (let i = 2; i < bars.length; i += 1) {
    if (bars[i].low > bars[i - 2].high) {
      const fvg = { type: "bullish", high: bars[i].low, low: bars[i - 2].high, index: i, time: bars[i].time, mitigated: false };
      for (let j = i + 1; j < bars.length; j += 1) if (bars[j].low <= fvg.low) { fvg.mitigated = true; break; }
      fvgs.push(fvg);
    } else if (bars[i].high < bars[i - 2].low) {
      const fvg = { type: "bearish", high: bars[i - 2].low, low: bars[i].high, index: i, time: bars[i].time, mitigated: false };
      for (let j = i + 1; j < bars.length; j += 1) if (bars[j].high >= fvg.high) { fvg.mitigated = true; break; }
      fvgs.push(fvg);
    }
  }
  return fvgs.slice(-12);
}

function findOrderBlocks(bars, breaks) {
  const blocks = [];
  for (const br of breaks) {
    for (let i = br.index - 1; i >= Math.max(0, br.index - 12); i -= 1) {
      const b = bars[i];
      const isBear = b.close < b.open;
      const isBull = b.close > b.open;
      if ((br.direction === "up" && isBear) || (br.direction === "down" && isBull)) {
        blocks.push({
          type: br.direction === "up" ? "bullish" : "bearish",
          high: b.high, low: b.low, index: i, time: b.time,
          mitigated: false
        });
        break;
      }
    }
  }
  return blocks.slice(-5);
}

function findSweeps(bars, swings) {
  const sweeps = [];
  const lastHigh = swings.highs[swings.highs.length - 1] || null;
  const lastLow = swings.lows[swings.lows.length - 1] || null;
  for (let i = 1; i < bars.length; i += 1) {
    if (lastHigh && bars[i].high > lastHigh.price && bars[i].close < lastHigh.price) {
      sweeps.push({ type: "liquidity_sweep_high", price: bars[i].high, level: lastHigh.price, index: i, time: bars[i].time });
    }
    if (lastLow && bars[i].low < lastLow.price && bars[i].close > lastLow.price) {
      sweeps.push({ type: "liquidity_sweep_low", price: bars[i].low, level: lastLow.price, index: i, time: bars[i].time });
    }
  }
  return sweeps.slice(-5);
}

function findEqualLevels(swings) {
  const levels = [];
  const cluster = (list, type) => {
    for (let i = 1; i < list.length; i += 1) {
      const a = list[i - 1].price;
      const b = list[i].price;
      const tol = Math.max(a, b) * 0.001;
      if (Math.abs(a - b) <= tol) levels.push({ type, price: (a + b) / 2, count: 2, index: list[i].index });
    }
  };
  cluster(swings.highs, "equal_highs");
  cluster(swings.lows, "equal_lows");
  return levels.slice(-6);
}

function buildPlan(bars, structure, swings, blocks) {
  const last = bars[bars.length - 1];
  if (!last || structure === "ranging") {
    return {
      ok: false, side: null, entry: null, stop: null, target1: null, target2: null, target3: null,
      rr: null, rule: "No clear structure: ranging market, no directional plan from own SMC engine.",
      caution: "Ranging: wait for a BOS/CHoCH before acting."
    };
  }
  const entry = last.close;
  const bufBase = Math.max(entry * 0.0005, (bars[bars.length - 1].high - bars[bars.length - 1].low) * 0.1);
  let stop = null;
  let rule = "";
  const lastBlock = blocks[blocks.length - 1] || null;
  if (structure === "uptrend") {
    const swingLow = swings.lows.length ? swings.lows[swings.lows.length - 1].price : null;
    const blockLow = lastBlock && lastBlock.type === "bullish" ? lastBlock.low : null;
    stop = Math.min(...[swingLow, blockLow].filter((v) => v !== null)) - bufBase;
    if (swingLow === null && blockLow === null) stop = entry - bufBase * 4;
    rule = blockLow !== null ? "Long bias: stop beyond the bullish order block." : "Long bias: stop beyond the last swing low.";
    const risk = entry - stop;
    if (!(risk > 0)) return { ok: false, side: null, entry: null, stop: null, target1: null, target2: null, target3: null, rr: null, rule: "Invalid stop placement; no plan.", caution: "Structure unclear at entry." };
    const above = swings.highs.map((s) => s.price).filter((p) => p > entry + risk * 0.5).sort((a, b) => a - b);
    const t1 = above.length ? above[0] : entry + risk;
    const t2 = Math.max(entry + risk * 1.5, t1 + risk * 0.5);
    const t3 = Math.max(entry + risk * 2, t2 + risk * 0.5);
    return { ok: true, side: "long", entry, stop: Math.round(stop * 1e6) / 1e6, target1: t1, target2: t2, target3: t3, rr: risk ? Math.round(((t1 - entry) / risk) * 10) / 10 : null, rule, status: "rule-based" };
  }
  const swingHigh = swings.highs.length ? swings.highs[swings.highs.length - 1].price : null;
  const blockHigh = lastBlock && lastBlock.type === "bearish" ? lastBlock.high : null;
  stop = Math.max(...[swingHigh, blockHigh].filter((v) => v !== null)) + bufBase;
  if (swingHigh === null && blockHigh === null) stop = entry + bufBase * 4;
  rule = blockHigh !== null ? "Short bias: stop beyond the bearish order block." : "Short bias: stop beyond the last swing high.";
  const risk = stop - entry;
  if (!(risk > 0)) return { ok: false, side: null, entry: null, stop: null, target1: null, target2: null, target3: null, rr: null, rule: "Invalid stop placement; no plan.", caution: "Structure unclear at entry." };
  const below = swings.lows.map((s) => s.price).filter((p) => p < entry - risk * 0.5).sort((a, b) => b - a);
  const t1 = below.length ? below[0] : entry - risk;
  const t2 = Math.min(entry - risk * 1.5, t1 - risk * 0.5);
  const t3 = Math.min(entry - risk * 2, t2 - risk * 0.5);
  return { ok: true, side: "short", entry, stop: Math.round(stop * 1e6) / 1e6, target1: t1, target2: t2, target3: t3, rr: risk ? Math.round(((entry - t1) / risk) * 10) / 10 : null, rule, status: "rule-based" };
}

// Main entry: bars ascending -> FXSynapse-compatible shape.
function analyzeCandles(bars) {
  const clean = (Array.isArray(bars) ? bars : []).filter((b) => b && [b.open, b.high, b.low, b.close].every(Number.isFinite));
  if (clean.length < 10) {
    return {
      label: "own-smc-insufficient", bars: clean, digits: null, marketStructure: "ranging",
      swings: { highs: [], lows: [] }, breaks: [], orderBlocks: [], fvgs: [], sweeps: [], equalLevels: [],
      plan: { ok: false, side: null, caution: "Not enough real candles for structure analysis." },
      meta: { engine: "vertex-own-smc", note: "Insufficient candles; no plan fabricated." }
    };
  }
  const swings = findSwings(clean, 2);
  const initial = classifyStructure(swings);
  const { breaks, finalTrend } = findBreaks(clean, swings);
  const structure = finalTrend === "uptrend" || finalTrend === "downtrend" ? finalTrend : initial;
  const fvgs = findFvgs(clean);
  const blocks = findOrderBlocks(clean, breaks);
  const plan = buildPlan(clean, structure, swings, blocks);
  const last = clean[clean.length - 1];
  return {
    label: "own-smc",
    bars: clean,
    digits: decimalsOf(last.close),
    marketStructure: structure,
    swings,
    breaks: breaks.slice(-8),
    orderBlocks: blocks,
    fvgs,
    sweeps: findSweeps(clean, swings),
    equalLevels: findEqualLevels(swings),
    levels: [],
    plan,
    meta: { engine: "vertex-own-smc", note: "Rule-based structure from real candles. Not advice and no claim about outcomes." }
  };
}

module.exports = { analyzeCandles, findSwings, classifyStructure, findBreaks, findFvgs, findOrderBlocks, findSweeps, findEqualLevels, buildPlan };
