// Vertex Core — authentication middleware.
// Reusable auth gates: requireUser (Supabase token validation) and adminEmailGate.

const crypto = require("crypto");

function isAdminEmail(email, adminEmail) {
  return Boolean(adminEmail) && String(email || "").toLowerCase() === String(adminEmail || "").toLowerCase();
}

async function requireUser(req, res, next, { SUPABASE_URL, SUPABASE_ANON_KEY, ADMIN_EMAIL } = {}) {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return res.status(503).json({ error: "Accounts are not set up on this server yet." });
  }
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");
  if (!match) {
    return res.status(401).json({ error: "Please log in to scan charts." });
  }
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${match[1]}` },
      signal: AbortSignal.timeout(8000)
    });
    if (r.status === 401 || r.status === 403) {
      return res.status(401).json({ error: "Your session has expired. Please log in again." });
    }
    if (!r.ok) {
      console.error("Supabase user check failed:", r.status);
      return res.status(502).json({ error: "Could not verify your account right now. Please try again." });
    }
    const user = await r.json();
    if (!user?.id) {
      return res.status(401).json({ error: "Please log in to scan charts." });
    }
    req.user = { id: user.id, email: user.email, token: match[1] };
    next();
  } catch (err) {
    console.error("Supabase user check error:", err.message);
    res.status(502).json({ error: "Could not verify your account right now. Please try again." });
  }
}

function adminEmailGate(req, res, next, adminEmail) {
  if ((req.user?.email || "").toLowerCase() !== String(adminEmail || "").toLowerCase()) {
    return res.status(403).json({ error: "Not authorized." });
  }
  next();
}

module.exports = { isAdminEmail, requireUser, adminEmailGate };