// Vertex Command — client session helper check (offline, deterministic).
//
// Loads command/public/command-auth.js in a VM with mock localStorage/fetch
// and verifies token expiry detection, refresh-token renewal, 401 retry,
// session persistence and redirect-to-login when renewal fails.
//
// Run: node scripts/command-auth-helper-check.js

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const HELPER_PATH = path.join(__dirname, "..", "command", "public", "command-auth.js");
const HELPER_SRC = fs.readFileSync(HELPER_PATH, "utf8");

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? " :: " + detail : "")); }
}

function makeJwt(expSeconds, sub) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return b64({ alg: "HS256", typ: "JWT" }) + "." + b64({ exp: expSeconds, sub: sub || "owner" }) + ".sig";
}

function makeEnv(opts) {
  const store = new Map(Object.entries(opts.storage || {}));
  const calls = [];
  const redirects = [];
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
  const jsonResponse = (status, obj) => ({
    status,
    ok: status >= 200 && status < 300,
    json: async () => obj,
    text: async () => JSON.stringify(obj)
  });
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    if (String(url) === "/config.js") {
      return { status: 200, ok: true, text: async () => 'window.APP_CONFIG = {"supabaseUrl":"https://proj.example.test","supabaseAnonKey":"anon-key-test","ready":true};' };
    }
    if (opts.fetch) return opts.fetch(String(url), init || {}, jsonResponse);
    return jsonResponse(404, { error: "not mocked" });
  };
  const sandbox = {
    localStorage,
    fetch,
    atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
    btoa: (s) => Buffer.from(String(s), "binary").toString("base64"),
    console,
    Date,
    JSON,
    Promise,
    location: {
      pathname: opts.pathname || "/command/customers",
      replace: (u) => redirects.push(u)
    }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(HELPER_SRC, sandbox);
  return { auth: sandbox.VertexCommandAuth, store, calls, redirects };
}

(async () => {
  const now = Math.floor(Date.now() / 1000);
  const fresh = makeJwt(now + 3600, "fresh");
  const fresh2 = makeJwt(now + 3600, "fresh2");
  const expired = makeJwt(now - 3600, "expired");

  console.log("\n1. Fresh access token");
  {
    const env = makeEnv({
      storage: { vx_command_token: fresh },
      fetch: (url) => url === "/api/admin/users" ? ({ status: 200, ok: true, json: async () => ({ users: [{ id: "1" }] }) }) : null
    });
    const out = await env.auth.api("/api/admin/users");
    check("returns parsed JSON", out.users.length === 1);
    const call = env.calls.find((c) => c.url === "/api/admin/users");
    check("sends Bearer access token", call && call.init.headers.Authorization === "Bearer " + fresh);
    check("does not call refresh endpoint", !env.calls.some((c) => c.url.includes("grant_type=refresh_token")));
    check("does not redirect", env.redirects.length === 0);
  }

  console.log("\n2. Expired access token refreshes before the request");
  {
    const env = makeEnv({
      storage: { vx_command_token: expired, vx_command_refresh: "refresh-1" },
      fetch: (url, init, respond) => {
        if (url.startsWith("https://proj.example.test/auth/v1/token?grant_type=refresh_token")) {
          const body = JSON.parse(init.body || "{}");
          if (body.refresh_token === "refresh-1") return respond(200, { access_token: fresh, refresh_token: "refresh-2" });
          return respond(400, { error: "invalid_grant" });
        }
        if (url === "/api/admin/users") {
          const okAuth = init.headers.Authorization === "Bearer " + fresh;
          return respond(okAuth ? 200 : 401, okAuth ? { users: [{ id: "1" }] } : { error: "Session expired." });
        }
        return respond(404, {});
      }
    });
    const out = await env.auth.api("/api/admin/users");
    check("request succeeds after refresh", out.users.length === 1);
    const refreshCall = env.calls.find((c) => c.url.includes("grant_type=refresh_token"));
    check("calls Supabase refresh-token grant with apikey + refresh token", refreshCall && refreshCall.init.headers.apikey === "anon-key-test" && JSON.parse(refreshCall.init.body).refresh_token === "refresh-1", refreshCall && refreshCall.url);
    check("stores rotated access token", env.store.get("vx_command_token") === fresh);
    check("stores rotated refresh token", env.store.get("vx_command_refresh") === "refresh-2");
    check("does not redirect", env.redirects.length === 0);
  }

  console.log("\n3. Server 401 triggers refresh and one retry");
  {
    let apiCalls = 0;
    const env = makeEnv({
      storage: { vx_command_token: "stale-but-unexpired." + fresh.split(".")[1] + ".sig", vx_command_refresh: "refresh-1" },
      fetch: (url, init, respond) => {
        if (url.includes("grant_type=refresh_token")) return respond(200, { access_token: fresh2, refresh_token: "refresh-3" });
        if (url === "/api/admin/users") {
          apiCalls++;
          const okAuth = init.headers.Authorization === "Bearer " + fresh2;
          return respond(okAuth ? 200 : 401, okAuth ? { users: [{ id: "2" }] } : { error: "Session expired." });
        }
        return respond(404, {});
      }
    });
    // The stale token carries a future exp so only the 401 path can fix it.
    const stalePayload = JSON.parse(Buffer.from(env.store.get("vx_command_token").split(".")[1], "base64url").toString());
    check("stale token is not expired by clock (tests the 401 path)", stalePayload.exp > now);
    const out = await env.auth.api("/api/admin/users");
    check("retry after 401 succeeds", out.users.length === 1 && apiCalls === 2, "apiCalls=" + apiCalls);
    check("rotated tokens stored after 401 refresh", env.store.get("vx_command_token") === fresh2 && env.store.get("vx_command_refresh") === "refresh-3");
    check("does not redirect", env.redirects.length === 0);
  }

  console.log("\n4. Refresh failure clears session and redirects to login");
  {
    const env = makeEnv({
      storage: { vx_command_token: expired, vx_command_refresh: "bad-refresh" },
      fetch: (url, init, respond) => {
        if (url.includes("grant_type=refresh_token")) return respond(400, { error: "invalid_grant" });
        return respond(401, { error: "Session expired." });
      }
    });
    let message = "";
    try { await env.auth.api("/api/admin/users"); } catch (e) { message = e.message; }
    check("rejects with session-expired message", message === "Session expired. Please sign in again.", message);
    check("clears both tokens", env.store.get("vx_command_token") === undefined && env.store.get("vx_command_refresh") === undefined);
    check("redirects to /command/login", env.redirects.includes("/command/login"), JSON.stringify(env.redirects));
  }

  console.log("\n5. No session at all");
  {
    const env = makeEnv({});
    let message = "";
    try { await env.auth.api("/api/admin/users"); } catch (e) { message = e.message; }
    check("rejects and redirects to login", message.includes("Session expired") && env.redirects.includes("/command/login"));
    check("makes no API request", !env.calls.some((c) => c.url === "/api/admin/users"));
  }

  console.log("\n6. Non-401 errors surface the server message without clearing session");
  {
    const env = makeEnv({
      storage: { vx_command_token: fresh },
      fetch: (url, init, respond) => respond(403, { error: "Not authorized." })
    });
    let message = "";
    try { await env.auth.api("/api/admin/users"); } catch (e) { message = e.message; }
    check("throws server error message", message === "Not authorized.", message);
    check("keeps token", env.store.get("vx_command_token") === fresh);
    check("does not redirect", env.redirects.length === 0);
  }

  console.log("\n7. Session helpers");
  {
    const env = makeEnv({});
    env.auth.setSession({ access_token: fresh, refresh_token: "r" });
    check("setSession stores both tokens", env.auth.getToken() === fresh && env.auth.getRefreshToken() === "r" && env.auth.hasSession() === true);
    env.auth.clearSession();
    check("clearSession removes both", env.auth.hasSession() === false);
    env.store.set("vx_command_refresh", "only-refresh");
    check("refresh-only session counts as a session", env.auth.hasSession() === true);
    check("isExpiring flags expired token", env.auth.isExpiring(expired) === true);
    check("isExpiring accepts fresh token", env.auth.isExpiring(fresh) === false);
    check("malformed token treated as expiring", env.auth.isExpiring("not-a-jwt") === true);
  }

  console.log(`\n${pass}/${pass + fail} passed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
