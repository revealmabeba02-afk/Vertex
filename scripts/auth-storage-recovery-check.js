// Cross-storage session recovery checks (mobile session-bounce follow-up).
// Loads the real public/auth-client.js in a stubbed browser environment and
// proves getSession() recovers a session stored in the "other" store.

"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed += 1; console.log("  ok  " + name); }
  else { failed += 1; console.log("FAIL  " + name + (extra ? " — " + extra : "")); }
}

function makeStorage() {
  // Mimic real Web Storage: stored keys are OWN enumerable properties,
  // which is what Object.keys(localStorage) returns in a browser.
  const store = {
    getItem(k) { return Object.prototype.hasOwnProperty.call(this, k) ? this[k] : null; },
    setItem(k, v) { this[k] = String(v); },
    removeItem(k) { delete this[k]; }
  };
  return store;
}

function loadAuth({ localData, sessionData }) {
  const localStorage = makeStorage();
  const sessionStorage = makeStorage();
  for (const [k, v] of Object.entries(localData || {})) localStorage.setItem(k, v);
  for (const [k, v] of Object.entries(sessionData || {})) sessionStorage.setItem(k, v);

  const client = {
    auth: {
      getSession: async () => ({ data: { session: null } }),
      setSession: async ({ access_token, refresh_token }) => {
        if (!access_token || !refresh_token) throw new Error("bad session");
        return { data: { session: { access_token, refresh_token, user: { id: "u1" } } } };
      }
    }
  };
  const sandbox = {
    window: {
      APP_CONFIG: { ready: true, supabaseUrl: "http://127.0.0.1", supabaseAnonKey: "anon" },
      supabase: { createClient: () => client }
    },
    localStorage,
    sessionStorage,
    console
  };
  sandbox.window.localStorage = localStorage;
  sandbox.window.sessionStorage = sessionStorage;
  vm.createContext(sandbox);
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "auth-client.js"), "utf8");
  vm.runInContext(src, sandbox);
  return sandbox.window.Auth;
}

const KEY = "sb-test-auth-token";
const storedSession = JSON.stringify({ access_token: "tok-A", refresh_token: "ref-A", expires_at: 9999999999 });

(async () => {
  console.log("1. auth cross-storage recovery");

  // Session only in localStorage, Remember flag OFF (getSession reads sessionStorage) -> recovered.
  const a1 = loadAuth({ localData: { [KEY]: storedSession }, sessionData: {} });
  const s1 = await a1.getSession();
  check("recovers session from localStorage when active store is empty", s1 && s1.access_token === "tok-A", JSON.stringify(s1));

  // Session only in sessionStorage -> recovered too.
  const a2 = loadAuth({ localData: {}, sessionData: { [KEY]: storedSession } });
  const s2 = await a2.getSession();
  check("recovers session from sessionStorage", s2 && s2.access_token === "tok-A");

  // Garbage entries are skipped, no crash.
  const a3 = loadAuth({ localData: { [KEY]: "not-json" }, sessionData: { other: "{}" } });
  const s3 = await a3.getSession();
  check("garbage storage entries ignored (null, no throw)", s3 === null);

  // Nothing stored anywhere -> null.
  const a4 = loadAuth({});
  const s4 = await a4.getSession();
  check("empty storage -> null", s4 === null);

  // SessionGuard shadow backup recovery (both stores).
  const a6 = loadAuth({ localData: { vertex_session_backup: storedSession }, sessionData: {} });
  const s6 = await a6.getSession();
  check("recovers from SessionGuard shadow backup (localStorage)", s6 && s6.access_token === "tok-A");
  const a7 = loadAuth({ localData: {}, sessionData: { vertex_session_backup: storedSession } });
  const s7 = await a7.getSession();
  check("recovers from SessionGuard shadow backup (sessionStorage)", s7 && s7.access_token === "tok-A");

  // Array-shaped legacy storage value also recovered.
  const a5 = loadAuth({ localData: { [KEY]: JSON.stringify([{ access_token: "tok-B", refresh_token: "ref-B" }, null, null, null, null]) } });
  const s5 = await a5.getSession();
  check("legacy array-shaped session recovered", s5 && s5.access_token === "tok-B");

  console.log(`\n${passed + failed} checks: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
