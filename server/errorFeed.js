// Live error feed for the Command Center.
//
// In-memory ring buffer of real errors and warnings only. Nothing here is
// invented, and it resets on restart. logError() always mirrors to console.error
// so a crash is visible in server logs even if nobody opens the admin panel.

const ERRORS = [];
const MAX_ERRORS = 200;
const LEVELS = new Set(["error", "warn", "info"]);

// Accepts logError(level, source, message) or logError(source, message) —
// the two-argument form defaults to level "error".
function logError(level, source, message) {
  let lvl = level;
  let src = source;
  let msg = message;
  if (!LEVELS.has(String(lvl || "").toLowerCase())) {
    msg = src;
    src = lvl;
    lvl = "error";
  }
  const entry = {
    at: new Date().toISOString(),
    level: String(lvl).toLowerCase(),
    source: String(src || "server").slice(0, 80),
    message: String(msg == null ? "" : (msg && msg.stack ? msg.stack : msg))
      .replace(/\s+/g, " ")
      .slice(0, 1000)
  };
  try {
    ERRORS.push(entry);
    if (ERRORS.length > MAX_ERRORS) ERRORS.splice(0, ERRORS.length - MAX_ERRORS);
  } catch {
    // Logging must never break the caller.
  }
  console.error(`[${entry.level.toUpperCase()}] ${entry.source}: ${entry.message}`);
  return entry;
}

// Newest first, capped for transport.
function getErrors(limit = 200) {
  const n = Math.max(1, Math.min(MAX_ERRORS, Number(limit) || 200));
  return ERRORS.slice(-n).reverse();
}

module.exports = { logError, getErrors, MAX_ERRORS };
