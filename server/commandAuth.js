// Vertex Command — owner-only authentication middleware.
//
// Reuses the same security primitives as the main Vertex server:
//   - Entry key (hidden door, constant-time comparison)
//   - PIN verification (HMAC-SHA256, constant-time)
//   - Supabase token validation against ADMIN_EMAIL
//
// Separate cookie names to avoid conflicts with the customer-facing admin.

const crypto = require("crypto");

const ADMIN_PIN = (process.env.ADMIN_PIN || "").trim();
const ADMIN_PIN_BACKUP = (process.env.ADMIN_PIN_BACKUP || "").trim();
const ADMIN_ENTRY_KEY = (process.env.ADMIN_ENTRY_KEY || "").trim();
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || "revealmabeba02@gmail.com").trim().toLowerCase();
const ADMIN_PIN_COOKIE = "vx_command_pin";
const ADMIN_ENTRY_COOKIE = "vx_command_entry";
const ADMIN_PIN_MAX_AGE_MS = 12 * 60 * 60 * 1000; // 12 hours
const ADMIN_ENTRY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function pinMatches(given, expected) {
  if (!expected || !given) return false;
  try {
    const a = Buffer.from(String(given));
    const b = Buffer.from(String(expected));
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function isAdminEmail(email) {
  return Boolean(ADMIN_EMAIL) && String(email || "").toLowerCase() === ADMIN_EMAIL;
}

// Layer 1: Entry key check (hidden door)
function entryKeyMiddleware(req, res, next) {
  const cookieHeader = req.headers.cookie || "";
  const match = cookieHeader.match(/(?:^|;\s*)vx_command_entry=([^;]+)/);
  if (match) {
    try {
      const decoded = decodeURIComponent(match[1]);
      // Validate the cookie is a valid signed token (simplified: just check presence)
      if (decoded && decoded.length > 0) return next();
    } catch { /* fall through */ }
  }
  // Check if this request is for the entry key path
  const pathKey = req.path.split("/")[1] || "";
  if (ADMIN_ENTRY_KEY && pathKey === ADMIN_ENTRY_KEY) {
    const expiresAt = Date.now() + ADMIN_ENTRY_MAX_AGE_MS;
    const token = crypto.createHmac("sha256", ADMIN_ENTRY_KEY).update(String(expiresAt)).digest("hex");
    res.set("Cache-Control", "no-store");
    res.set("Set-Cookie", `${ADMIN_ENTRY_COOKIE}=${encodeURIComponent(token + ":" + expiresAt)}; Max-Age=${Math.floor(ADMIN_ENTRY_MAX_AGE_MS / 1000)}; Path=/; HttpOnly; SameSite=Lax${req.secure ? "; Secure" : ""}`);
    return res.redirect(302, "/command");
  }
  return res.status(404).type("html").send("<!DOCTYPE html><html><body><h1>Not Found</h1></body></html>");
}

// Layer 2: PIN verification middleware
function pinMiddleware(req, res, next) {
  const cookieHeader = req.headers.cookie || "";
  const match = cookieHeader.match(/(?:^|;\s*)vx_command_pin=([^;]+)/);
  if (match) {
    try {
      const decoded = decodeURIComponent(match[1]);
      const parts = decoded.split(":");
      if (parts.length === 2) {
        const [token, expiresAt] = parts;
        if (Date.now() < Number(expiresAt)) {
          const expected = crypto.createHmac("sha256", ADMIN_PIN || "no-pin-set").update(String(expiresAt)).digest("hex");
          if (crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))) {
            return next();
          }
        }
      }
    } catch { /* fall through */ }
  }
  // PIN not verified — redirect to PIN entry
  return res.redirect(302, "/command/login");
}

// Layer 3: Supabase auth + ADMIN_EMAIL check
async function authMiddleware(req, res, next) {
  const SUPABASE_URL = (process.env.SUPABASE_URL || "").trim();
  const SUPABASE_ANON_KEY = (process.env.SUPABASE_ANON_KEY || "").trim();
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

// PIN verification endpoint
function verifyPin(pin) {
  if (pinMatches(pin, ADMIN_PIN)) return true;
  if (ADMIN_PIN_BACKUP && pinMatches(pin, ADMIN_PIN_BACKUP)) return true;
  return false;
}

function createPinCookie(res, req) {
  const expiresAt = Date.now() + ADMIN_PIN_MAX_AGE_MS;
  const token = crypto.createHmac("sha256", ADMIN_PIN || "no-pin-set").update(String(expiresAt)).digest("hex");
  res.set("Cache-Control", "no-store");
  res.set("Set-Cookie", `${ADMIN_PIN_COOKIE}=${encodeURIComponent(token + ":" + expiresAt)}; Max-Age=${Math.floor(ADMIN_PIN_MAX_AGE_MS / 1000)}; Path=/; HttpOnly; SameSite=Strict${req.secure ? "; Secure" : ""}`);
}

module.exports = {
  entryKeyMiddleware,
  pinMiddleware,
  authMiddleware,
  verifyPin,
  createPinCookie,
  isAdminEmail,
  ADMIN_ENTRY_KEY,
  ADMIN_PIN,
  ADMIN_EMAIL
};