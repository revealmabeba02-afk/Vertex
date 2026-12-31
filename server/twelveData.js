// TwelveData free-tier candle fallback (zero-budget resilience).
//
// Used ONLY when FXSynapse (primary) fails on the live-candles endpoint.
// Key-gated: with TWELVEDATA_API_KEY unset this module is inert and the
// caller gets null — no request is made, nothing is faked. The watcher
// deliberately keeps using FXSynapse only, because it needs the full
// plan/structure shape that candles alone cannot honestly provide.

"use strict";

const INTERVALS = { M1: "1min", M5: "5min", M15: "15min", M30: "30min", H1: "1h", H4: "4h", D1: "1day", W1: "1week" };

function intervalFor(timeframe) {
  return INTERVALS[String(timeframe || "").toUpperCase()] || null;
}

// TwelveData returns newest-first values with string numbers and a
// "datetime" string. Map to the {time, open, high, low, close} bar shape
// extractCandles() in analysisMapper.js already understands (ascending).
function mapTwelveDataValues(values) {
  if (!Array.isArray(values)) return [];
  const bars = [];
  for (const v of values) {
    if (!v || typeof v !== "object") continue;
    const time = Math.floor(Date.parse(v.datetime) / 1000);
    const open = Number(v.open);
    const high = Number(v.high);
    const low = Number(v.low);
    const close = Number(v.close);
    if (!Number.isFinite(time) || ![open, high, low, close].every(Number.isFinite)) continue;
    bars.push({ time, open, high, low, close });
  }
  bars.sort((a, b) => a.time - b.time);
  return bars;
}

async function fetchTwelveDataCandles(symbol, timeframe, fetchImpl) {
  const apiKey = String(process.env.TWELVEDATA_API_KEY || "").trim();
  const interval = intervalFor(timeframe);
  if (!apiKey || !interval) return null;
  const doFetch = fetchImpl || fetch;
  try {
    const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}&interval=${interval}&outputsize=200&apikey=${apiKey}`;
    const res = await doFetch(url, { signal: AbortSignal.timeout(15000) });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.status === "error" || !Array.isArray(data.values)) return null;
    const bars = mapTwelveDataValues(data.values);
    return bars.length ? { bars, digits: null } : null;
  } catch (err) {
    console.error("TwelveData fallback failed:", err.message);
    return null;
  }
}

module.exports = { intervalFor, mapTwelveDataValues, fetchTwelveDataCandles };
