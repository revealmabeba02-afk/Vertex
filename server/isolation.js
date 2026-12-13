// Vertex isolation guard — local/test runs only.
//
// Enabled ONLY by an explicit process environment variable:
//
//   VERTEX_ISOLATION=1
//
// It can never be enabled by a request, query string, cookie, admin action or
// a value in server/.env. When enabled:
//   - server/.env is NOT loaded (no production credentials enter the process)
//   - provider/email/Render keys are removed from process.env
//   - all scheduled agents, the watcher and payment pollers are not started
//   - AI probes, AI briefings and AI key checks are skipped at the route level
//   - outbound network is blocked except loopback (127.0.0.1 / localhost / ::1)
//
// When VERTEX_ISOLATION is absent, every function here is a no-op and
// production behaviour is unchanged.

const ISOLATED_TEST_MODE = String(process.env.VERTEX_ISOLATION || "").trim() === "1";

const BLOCKED_HOSTS = [];

function isLoopbackHostname(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "127.0.0.1" || h === "::1";
}

function hostFromValue(value) {
  if (!value) return "";
  try {
    if (typeof value === "string" || value instanceof URL) {
      const u = new URL(String(value));
      return u.hostname;
    }
    if (typeof value === "object") {
      const raw = value.hostname || value.host || "";
      if (!raw) return "";
      // Strip a trailing port (but not from an IPv6 literal).
      if (raw.startsWith("[")) return raw.slice(1, raw.indexOf("]"));
      return raw.split(":")[0];
    }
  } catch {
    /* fall through */
  }
  return "";
}

function isLoopbackUrl(value) {
  try {
    const u = new URL(String(value));
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return isLoopbackHostname(u.hostname);
  } catch {
    return false;
  }
}

function failClosed(problems) {
  console.error("\n[ISOLATION] Refusing to start: isolation mode is incomplete.");
  problems.forEach((p) => console.error("  - " + p));
  console.error(
    "Fix the environment or remove VERTEX_ISOLATION. Nothing was started.\n"
  );
  process.exit(1);
}

function validateIsolation() {
  if (!ISOLATED_TEST_MODE) return;

  const problems = [];

  if (String(process.env.NODE_ENV || "").toLowerCase() === "production") {
    problems.push("NODE_ENV must not be 'production'");
  }
  if (process.env.RENDER) problems.push("RENDER must be unset (this is not a Render process)");
  if (process.env.RENDER_API_KEY) problems.push("RENDER_API_KEY must be unset");
  if (String(process.env.AUTO_DEPLOY_ENABLED || "").toLowerCase() === "true") {
    problems.push("AUTO_DEPLOY_ENABLED must not be true");
  }
  if (String(process.env.BINANCE_PAYMENTS_ENABLED || "").toLowerCase() === "true") {
    problems.push("BINANCE_PAYMENTS_ENABLED must not be true");
  }

  const supabaseUrl = process.env.SUPABASE_URL || "";
  if (supabaseUrl && !isLoopbackUrl(supabaseUrl)) {
    problems.push("SUPABASE_URL must be empty or loopback (127.0.0.1 / localhost)");
  }
  const publicBaseUrl = process.env.PUBLIC_BASE_URL || "";
  if (publicBaseUrl && !isLoopbackUrl(publicBaseUrl)) {
    problems.push("PUBLIC_BASE_URL must be empty or loopback (127.0.0.1 / localhost)");
  }

  const mustBeFalse = [
    "WATCH_ENABLED",
    "OPS_AGENT_ENABLED",
    "DAILY_AGENT_ENABLED",
    "DAILY_REACH_ENABLED"
  ];
  mustBeFalse.forEach((key) => {
    if (String(process.env[key] || "").toLowerCase() !== "false") {
      problems.push(key + " must be 'false'");
    }
  });

  if (String(process.env.INBOX_POLL_MS || "") !== "0") {
    problems.push("INBOX_POLL_MS must be '0'");
  }

  if (problems.length) failClosed(problems);
}

function clearEnv(prefixes) {
  Object.keys(process.env).forEach((key) => {
    if (prefixes.some((prefix) => key.startsWith(prefix))) {
      delete process.env[key];
    }
  });
}

function sanitizeProviderEnv() {
  if (!ISOLATED_TEST_MODE) return;

  // Remove every credential that could reach an external provider. Loopback
  // test credentials for Supabase/admin remain available.
  clearEnv([
    "ANTHROPIC_",
    "GEMINI_",
    "GROQ_",
    "OPENCODE_GO_",
    "NOTRACK_",
    "RENDER_",
    "RESEND_",
    "METAAPI_",
    "BINANCE_",
    "YOUTUBE_",
    "WHOP_",
    "PEACH_",
    "YOCO_",
    "PAYPAL_",
    "FXSYNAPSE_",
    "SUPPORT_FULFILL_",
    "LINK_ALERT_",
    "MENTORSHIP_"
  ]);

  // The server refuses to boot without a provider key; a clearly fake value
  // keeps startup working while the outbound guard blocks every request.
  process.env.FXSYNAPSE_API_KEY = "isolation-disabled";
  process.env.BINANCE_PAYMENTS_ENABLED = "false";
}

function registerBlocked(host) {
  const safeHost = host || "(unparsable)";
  BLOCKED_HOSTS.push(safeHost);
  console.error("[ISOLATION] Blocked outbound request to " + safeHost);
}

function installOutboundGuard() {
  if (!ISOLATED_TEST_MODE) return;

  const realFetch = global.fetch;
  global.fetch = function isolatedFetch(input, init) {
    const target =
      typeof input === "string"
        ? input
        : input && typeof input.url === "string"
        ? input.url
        : "";
    const host = hostFromValue(target);
    if (!isLoopbackHostname(host)) {
      registerBlocked(host);
      const err = new Error("Outbound network is disabled in isolation mode.");
      err.code = "VERTEX_ISOLATION_BLOCKED";
      return Promise.reject(err);
    }
    return realFetch(input, init);
  };

  // Defense in depth: block the classic http/https clients too, in case a
  // dependency bypasses global fetch.
  const http = require("http");
  const https = require("https");
  [http, https].forEach((mod) => {
    ["request", "get"].forEach((method) => {
      const original = mod[method];
      mod[method] = function isolatedRequest(...args) {
        const host = hostFromValue(args[0]);
        if (!isLoopbackHostname(host)) {
          registerBlocked(host);
          const err = new Error("Outbound network is disabled in isolation mode.");
          err.code = "VERTEX_ISOLATION_BLOCKED";
          throw err;
        }
        return original.apply(mod, args);
      };
    });
  });

  console.log(
    "[ISOLATION] Outbound guard active: only 127.0.0.1 / localhost / ::1 are reachable."
  );
}

function afterEnvLoad() {
  if (!ISOLATED_TEST_MODE) return;
  validateIsolation();
  sanitizeProviderEnv();
  installOutboundGuard();
  console.log(
    "[ISOLATION] mode active: server/.env skipped, provider keys removed, schedulers disabled."
  );
}

function getBlockedHosts() {
  return BLOCKED_HOSTS.slice();
}

module.exports = {
  ISOLATED_TEST_MODE,
  isLoopbackHostname,
  isLoopbackUrl,
  validateIsolation,
  sanitizeProviderEnv,
  installOutboundGuard,
  afterEnvLoad,
  getBlockedHosts
};
