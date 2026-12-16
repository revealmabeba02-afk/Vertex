const crypto = require("crypto");
const SCAN_TOKEN_SECRET = (process.env.SCAN_TOKEN_SECRET || process.env.SUPPORT_FULFILL_SECRET || process.env.ADMIN_PIN || "").trim() || crypto.randomBytes(32).toString("hex");
function signScanToken(user, analysis, timeframe) {
  const payload = Buffer.from(JSON.stringify({
    u: String(user && (user.id || user.email) || "").toLowerCase(),
    e: Date.now() + 24 * 60 * 60 * 1000,
    p: String((analysis && analysis.pair_guess) || "").toUpperCase(),
    t: String(timeframe || "").toUpperCase()
  })).toString("base64url");
  const sig = crypto.createHmac("sha256", SCAN_TOKEN_SECRET).update(payload).digest("base64url");
  return payload + "." + sig;
}
function verifyScanToken(token, userId) {
  const parts = String(token || "").split(".");
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expected = crypto.createHmac("sha256", SCAN_TOKEN_SECRET).update(payload).digest("base64url");
  try {
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
  } catch { return false; }
  try {
    const p = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (String(p.u || "").toLowerCase() !== String(userId || "").toLowerCase()) return false;
    if (typeof p.e !== "number" || p.e < Date.now()) return false;
    return true;
  } catch { return false; }
}
const q3RateLimits = new Map();
function q3RateLimited(userId) {
  const now = Date.now();
  const windowMs = 60 * 60 * 1000;
  const max = 12;
  const arr = (q3RateLimits.get(userId) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) return true;
  arr.push(now);
  q3RateLimits.set(userId, arr);
  return false;
}
module.exports = { signScanToken, verifyScanToken, q3RateLimited };
