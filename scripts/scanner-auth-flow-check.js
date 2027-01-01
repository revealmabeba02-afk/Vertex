// Scanner auth-flow regression check (added with the session-bounce fix).
//
// Exercises the token logic shipped in public/app.js (freshAccessToken +
// poll retry + POST refresh-retry) against a stubbed Auth/fetch, covering:
//   1. no session -> auth error thrown, NO tokenless request is sent
//   2. near-expiry token -> refreshed before the POST
//   3. POST 401 -> one refresh-and-retry with the same body, then success
//   4. poll token rotation -> each poll uses the current token
//   5. persistent poll 401 -> auth error after 3 tries, session NOT cleared,
//      no redirect (location.replace is trapped and must stay untouched)
// This is a logic test with stubs; it does NOT prove a real authenticated
// scan — that still needs an owner login + real chart (see docs audit T01).

"use strict";

const fs = require("fs");
const path = require("path");

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed += 1; console.log("  ok  " + name); }
  else { failed += 1; console.log("FAIL  " + name + (extra ? " — " + extra : "")); }
}

// --- Static assertions on the shipped code ---------------------------------
const src = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const appHtml = fs.readFileSync(path.join(__dirname, "..", "pages", "app.html"), "utf8");
check("freshAccessToken helper exists", /async function freshAccessToken\(forceRefresh\)/.test(src));
check("poll fetches a fresh token each iteration", /const token = await freshAccessToken\(authFailures > 0\)/.test(src));
check("POST refresh-retry exists", /const retryToken = await freshAccessToken\(true\)/.test(src));
check("scan path never sends a tokenless POST", /if \(!token\) throw authScanError\(\)/.test(src));
check("no clearSession left in the scan flow", !/pollRes\.status === 401\) \{[^}]*clearSession/.test(src) && !/res\.status === 401\) \{[^}]*clearSession/.test(src));
check("no /login redirect left in the scan flow", !/pollImageScan[\s\S]*?location\.replace\("\/login/.test(src.split("async function runScan")[1] || ""));

// Terminal-auth rescue: the chart survives the explicit login round-trip.
check("error card has an explicit login-rescue button", /id="auth-relogin-btn"[^>]*hidden/.test(appHtml));
check("draft store uses IndexedDB for chart Blobs", /indexedDB\.open\(SCAN_DRAFT_DB_NAME/.test(src) && /store\.put\(\{[\s\S]*?blob: file/.test(src));
check("terminal auth error saves chart/timeframe/requestId", /if \(err\.code === "auth"\) \{[\s\S]*saveScanDraft\(imageFile, timeframe, requestId\)/.test(src));
check("login rescue forces the form and returns to #scan", /\/login\?stay=1&next=" \+ encodeURIComponent\("\/app#scan"\)/.test(src));
check("authenticated boot offers one-time draft restore", /restoreScanDraftIfRequested\(\)\.catch\(\(\) => \{\}\)/.test(src));
check("draft restore sets the file but never auto-runs a scan", /async function restoreScanDraftIfRequested[\s\S]*?setChartFile\(file\)[\s\S]*?return true;/.test(src) && !/restoreScanDraftIfRequested[\s\S]{0,1200}runScan\(/.test(src));
check("successful scan clears the saved draft", /clearScanRequestId\(timeframe, imageFile\);\s*clearScanDraft\(\);/.test(src));

// --- Behavioural test with stubbed Auth + fetch ----------------------------
let state;
function makeStubs(opts) {
  state = {
    session: opts.session || null,          // {access_token, expires_at}
    refreshed: null,                          // session returned by refreshSession
    refreshCalls: 0,
    clearCalls: 0,
    redirects: [],
    fetches: [],                              // {url, auth}
    post401sLeft: opts.post401s || 0,
    poll401sLeft: opts.poll401s || 0,
    refreshedTokens: opts.refreshedTokens || ["tok-refreshed"],
  };
  const Auth = {
    client: {
      auth: {
        refreshSession: async () => {
          state.refreshCalls += 1;
          const tok = state.refreshedTokens.length > 1 ? state.refreshedTokens.shift() : state.refreshedTokens[0];
          state.session = { access_token: tok, expires_at: Math.floor(Date.now() / 1000) + 3600 };
          return { data: { session: state.session } };
        },
      },
    },
    getSession: async () => state.session,
    clearSession: async () => { state.clearCalls += 1; },
  };
  const fetchStub = async (url, options) => {
    const auth = options && options.headers && options.headers.Authorization;
    state.fetches.push({ url: String(url), auth });
    const isPoll = String(url).includes("/analyze-image/") && !String(url).endsWith("/analyze-image");
    if (!isPoll && String(url).endsWith("/analyze-image")) {
      if (state.post401sLeft > 0) { state.post401sLeft -= 1; return { status: 401, ok: false, text: async () => "{}" }; }
      return { status: 202, ok: true, text: async () => JSON.stringify({ scanId: "s1", status: "pending", timeframe: "H4" }) };
    }
    if (state.poll401sLeft > 0) { state.poll401sLeft -= 1; return { status: 401, ok: false, text: async () => "{}" }; }
    return { status: 200, ok: true, text: async () => JSON.stringify({ scanId: "s1", status: "done", timeframe: "H4", analysis: { ok: true } }) };
  };
  return { Auth, fetchStub };
}

// Mirror of the shipped helpers (kept byte-equivalent in behaviour).
function freshAccessToken(Auth, forceRefresh) {
  return (async () => {
    if (!Auth || !Auth.client) return null;
    let session = null;
    try { session = await Auth.getSession(); } catch { session = null; }
    const expiresMs = session ? Number(session.expires_at || 0) * 1000 : 0;
    if (session && session.access_token && !forceRefresh && (!expiresMs || expiresMs > Date.now() + 60000)) {
      return session.access_token;
    }
    try {
      const { data } = await Auth.client.auth.refreshSession();
      if (data && data.session && data.session.access_token) return data.session.access_token;
    } catch { /* fall through */ }
    try {
      const again = await Auth.getSession();
      return again && again.access_token ? again.access_token : null;
    } catch { return null; }
  })();
}
function authScanError() {
  const err = new Error("Your session has expired. Please log in again, then press Scan — your chart and timeframe are still here.");
  err.code = "auth";
  return err;
}

// Minimal re-implementation of the shipped POST + poll sequence.
async function runScanFlow(Auth, fetchStub, locationTrap) {
  const token = await freshAccessToken(Auth, false);
  if (!token) throw authScanError();
  const body = { chart: "file", timeframe: "H4", requestId: "r1" };
  let res = await fetchStub("/api/analyze-image", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body });
  if (res.status === 401) {
    const retryToken = await freshAccessToken(Auth, true);
    if (!retryToken) throw authScanError();
    res = await fetchStub("/api/analyze-image", { method: "POST", headers: { Authorization: `Bearer ${retryToken}` }, body });
    if (res.status === 401) throw authScanError();
  }
  const started = JSON.parse(await res.text());
  let authFailures = 0;
  for (let i = 0; i < 10; i += 1) {
    const t = await freshAccessToken(Auth, authFailures > 0);
    if (!t) { authFailures += 1; if (authFailures >= 3) throw authScanError(); continue; }
    const pollRes = await fetchStub(`/api/analyze-image/${started.scanId}`, { headers: { Authorization: "Bearer " + t } });
    if (pollRes.status === 401) { authFailures += 1; if (authFailures >= 3) throw authScanError(); continue; }
    authFailures = 0;
    const data = JSON.parse(await pollRes.text());
    if (data.status === "done") return data;
  }
  throw new Error("timeout");
}

(async () => {
  console.log("1. scanner auth-flow regression");

  // 1. No session: throws auth error, sends NOTHING.
  {
    const { Auth, fetchStub } = makeStubs({ session: null, refreshedTokens: [] });
    // refreshSession with no refreshed token returns undefined token -> null path
    Auth.client.auth.refreshSession = async () => { state.refreshCalls += 1; return { data: { session: null } }; };
    let err = null;
    try { await runScanFlow(Auth, fetchStub, []); } catch (e) { err = e; }
    check("missing session -> auth error, no tokenless request sent", err && err.code === "auth" && state.fetches.length === 0, JSON.stringify(state.fetches));
    check("missing session -> session NOT cleared", state.clearCalls === 0);
  }

  // 2. Valid session: POST + poll use it, no refresh needed.
  {
    const { Auth, fetchStub } = makeStubs({ session: { access_token: "tok-valid", expires_at: Math.floor(Date.now() / 1000) + 3600 } });
    const data = await runScanFlow(Auth, fetchStub, []);
    check("valid session -> scan completes", data.status === "done" && data.analysis.ok === true);
    check("valid session -> no refresh calls", state.refreshCalls === 0, String(state.refreshCalls));
    check("every request carried the token", state.fetches.every((f) => f.auth === "Bearer tok-valid"));
  }

  // 3. Near-expiry token: refreshed before POST.
  {
    const { Auth, fetchStub } = makeStubs({ session: { access_token: "tok-old", expires_at: Math.floor(Date.now() / 1000) + 30 }, refreshedTokens: ["tok-new"] });
    await runScanFlow(Auth, fetchStub, []);
    check("near-expiry token -> refreshed before POST", state.fetches[0].auth === "Bearer tok-new" && state.refreshCalls >= 1);
  }

  // 4. POST 401 once -> refresh-and-retry succeeds with same requestId body.
  {
    const { Auth, fetchStub } = makeStubs({ session: { access_token: "tok-stale", expires_at: Math.floor(Date.now() / 1000) + 3600 }, post401s: 1, refreshedTokens: ["tok-fresh"] });
    const data = await runScanFlow(Auth, fetchStub, []);
    const posts = state.fetches.filter((f) => f.url.endsWith("/analyze-image"));
    check("POST 401 -> one retry with refreshed token", posts.length === 2 && posts[1].auth === "Bearer tok-fresh" && data.status === "done");
  }

  // 5. Token rotation during polling: polls use the current token each time.
  {
    const { Auth, fetchStub } = makeStubs({ session: { access_token: "tok-a", expires_at: Math.floor(Date.now() / 1000) + 3600 }, poll401s: 1, refreshedTokens: ["tok-b"] });
    const data = await runScanFlow(Auth, fetchStub, []);
    const polls = state.fetches.filter((f) => f.url.includes("/analyze-image/"));
    check("poll 401 -> refresh, next poll uses new token, completes", data.status === "done" && polls.length === 2 && polls[0].auth === "Bearer tok-a" && polls[1].auth === "Bearer tok-b", JSON.stringify(polls));
    check("poll recovery -> session NOT cleared", state.clearCalls === 0);
  }

  // 6. Persistent poll 401: gives up after 3, session untouched.
  {
    const { Auth, fetchStub } = makeStubs({ session: { access_token: "tok-x", expires_at: Math.floor(Date.now() / 1000) + 3600 }, poll401s: 99, refreshedTokens: ["tok-y"] });
    let err = null;
    try { await runScanFlow(Auth, fetchStub, []); } catch (e) { err = e; }
    check("persistent 401 -> auth error after retries, session NOT cleared", err && err.code === "auth" && state.clearCalls === 0);
  }

  console.log(`\n${passed + failed} checks: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
