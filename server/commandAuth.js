// Vertex Command — owner-only authentication middleware.
//
// Single Supabase login for the owner. No PIN layer.
// Reuses the same security primitives as the main Vertex server:
//   - Entry key (hidden door, HMAC-signed cookie, constant-time comparison)
//   - Supabase token validation against ADMIN_EMAIL

const crypto = require("crypto");

const ADMIN_ENTRY_KEY = (process.env.ADMIN_ENTRY_KEY || "").trim();
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || "revealmabeba02@gmail.com").trim().toLowerCase();
const SUPABASE_URL = (process.env.SUPABASE_URL || "").trim();
const SUPABASE_ANON_KEY = (process.env.SUPABASE_ANON_KEY || "").trim();
const ADMIN_ENTRY_COOKIE = "vx_command_entry";
const ADMIN_ENTRY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function isAdminEmail(email) {
  return Boolean(ADMIN_EMAIL) && String(email || "").toLowerCase() === ADMIN_EMAIL;
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function signEntry(expiresAt) {
  return crypto.createHmac("sha256", ADMIN_ENTRY_KEY || "no-entry-key-set").update(String(expiresAt)).digest("hex");
}

// Verify the HMAC-signed entry cookie set when the owner visits the hidden
// door. Mirrors the main server's entryCookieIsValid(); an unsigned or
// forged cookie is rejected, and no entry key configured means fail closed.
function entryCookieIsValid(cookieHeader) {
  if (!ADMIN_ENTRY_KEY) return false;
  const match = /(?:^|;\s*)vx_command_entry=([^;]+)/.exec(cookieHeader || "");
  if (!match) return false;
  let raw = "";
  try {
    raw = decodeURIComponent(match[1]);
  } catch {
    return false;
  }
  const sep = raw.lastIndexOf(":");
  if (sep <= 0) return false;
  const token = raw.slice(0, sep);
  const expiresAt = Number(raw.slice(sep + 1));
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return false;
  return safeEqual(token, signEntry(expiresAt));
}

// Layer 1: Entry key check (hidden door). Every Command route sits behind
// this middleware, so /command, its pages, static assets and the API proxy
// all require a valid signed door cookie.
function entryKeyMiddleware(req, res, next) {
  if (entryCookieIsValid(req.headers.cookie || "")) return next();

  let pathKey = "";
  try {
    pathKey = decodeURIComponent((req.path || "").split("/")[1] || "");
  } catch {
    pathKey = "";
  }

  if (ADMIN_ENTRY_KEY && safeEqual(pathKey, ADMIN_ENTRY_KEY)) {
    const expiresAt = Date.now() + ADMIN_ENTRY_MAX_AGE_MS;
    const token = signEntry(expiresAt);
    const isHttps = Boolean(req.secure) || String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
    res.set("Cache-Control", "no-store");
    res.set(
      "Set-Cookie",
      `${ADMIN_ENTRY_COOKIE}=${encodeURIComponent(token + ":" + expiresAt)}; Max-Age=${Math.floor(ADMIN_ENTRY_MAX_AGE_MS / 1000)}; Path=/; HttpOnly; SameSite=Lax${isHttps ? "; Secure" : ""}`
    );
    return res.redirect(302, "/command");
  }
  return res.status(404).type("html").send("<!DOCTYPE html><html><body><h1>Not Found</h1></body></html>");
}

// Layer 2: Supabase auth + ADMIN_EMAIL check
async function authMiddleware(req, res, next) {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return res.status(503).json({ error: "Accounts not configured." });
  }
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");
  if (!match) {
    return res.status(401).json({ error: "Please log in." });
  }
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${match[1]}` },
      signal: AbortSignal.timeout(8000)
    });
    if (!r.ok) {
      return res.status(401).json({ error: "Session expired." });
    }
    const user = await r.json();
    if (!user?.id || !isAdminEmail(user.email)) {
      return res.status(403).json({ error: "Not authorized." });
    }
    req.user = { id: user.id, email: user.email, token: match[1] };
    next();
  } catch (err) {
    console.error("Command auth error:", err.message);
    return res.status(502).json({ error: "Could not verify account." });
  }
}

module.exports = {
  entryKeyMiddleware,
  authMiddleware,
  entryCookieIsValid,
  isAdminEmail,
  ADMIN_ENTRY_KEY,
  ADMIN_EMAIL
};
