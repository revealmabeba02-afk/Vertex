// Vertex Command owner proof — shared signer (Command) / verifier (backend).
//
// Vertex Command has no PIN. After Command verifies the owner's Supabase
// session (ADMIN_EMAIL), its proxy signs each backend call with
// COMMAND_PROXY_SECRET, a server-only secret the browser never sees. The HMAC
// covers timestamp + HTTP method + full URL + the owner's Authorization header,
// so a proof cannot be replayed for another request, another account, or after
// MAX_AGE_MS. The backend still runs requireUser + ADMIN_EMAIL on every route;
// this proof only stands in for the legacy /admin PIN cookie.
const crypto = require("crypto");

const MAX_AGE_MS = 60 * 1000;

function payloadFor(ts, method, urlPath, authorization) {
  return `${ts}\n${String(method || "").toUpperCase()}\n${urlPath || ""}\n${authorization || ""}`;
}

function digest(secret, ts, method, urlPath, authorization) {
  return crypto
    .createHmac("sha256", String(secret))
    .update(payloadFor(ts, method, urlPath, authorization))
    .digest("hex");
}

// Returns "" when no secret is configured (fail closed at the verifier).
function sign(secret, method, urlPath, authorization, ts) {
  const s = String(secret || "");
  if (!s) return "";
  const stamp = Number.isFinite(ts) ? ts : Date.now();
  return `${stamp}.${digest(s, stamp, method, urlPath, authorization)}`;
}

// Returns true only for a fresh, correctly signed proof bound to this exact
// method, URL and Authorization header value.
function verify(secret, header, opts) {
  const s = String(secret || "");
  if (!s) return false;
  const raw = String(header || "").trim();
  if (!raw) return false;
  const sep = raw.lastIndexOf(".");
  if (sep <= 0) return false;
  const ts = Number(raw.slice(0, sep));
  const sig = raw.slice(sep + 1);
  const now = opts && Number.isFinite(opts.now) ? opts.now : Date.now();
  if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_AGE_MS) return false;
  if (!opts) return false;
  const expected = digest(s, ts, opts.method, opts.urlPath, opts.authorization);
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

module.exports = { MAX_AGE_MS, sign, verify };
