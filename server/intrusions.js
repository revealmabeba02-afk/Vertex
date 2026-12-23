// Agent 004 intrusion buffer and the in-memory kick list.
//
// Real unauthorized requests land here. No synthetic records, no persistence:
// a restart clears both the feed and the banned set.

const crypto = require("crypto");

const INTRUSIONS = [];
const MAX_INTRUSIONS = 200;
const BANNED = new Set();
const AUTO_KICK_THRESHOLD = 3;
let AUTO_KICK = true;

function norm(value) {
  return String(value == null ? "" : value).trim().toLowerCase().slice(0, 200);
}

function makeId() {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : Date.now() + "-" + crypto.randomBytes(6).toString("hex");
}

function banSubject(user, ip) {
  if (user && norm(user) !== "anonymous" && norm(user) !== "unknown") {
    BANNED.add("user:" + norm(user));
  }
  if (ip && norm(ip) && norm(ip) !== "unknown") {
    BANNED.add("ip:" + norm(ip));
  }
}

function isBanned({ user, id, ip } = {}) {
  return (
    (user && BANNED.has("user:" + norm(user))) ||
    (id && BANNED.has("user:" + norm(id))) ||
    (ip && BANNED.has("ip:" + norm(ip)))
  );
}

// Returns { entry, autoKicked, ipCount } so server.js can report agent 004's
// action through logAgentEvent without this module owning event logging.
function recordIntrusion({ user, ip, route, reason, action } = {}) {
  const entry = {
    id: makeId(),
    at: new Date().toISOString(),
    user: String(user || "anonymous").slice(0, 160),
    ip: String(ip || "unknown").slice(0, 80),
    route: String(route || "/").slice(0, 200),
    reason: String(reason || "unauthorized request").slice(0, 200),
    action: String(action || "logged").slice(0, 40)
  };
  INTRUSIONS.push(entry);
  if (INTRUSIONS.length > MAX_INTRUSIONS) {
    INTRUSIONS.splice(0, INTRUSIONS.length - MAX_INTRUSIONS);
  }

  const ipCount = INTRUSIONS.filter((e) => e.ip === entry.ip).length;
  let autoKicked = false;
  if (AUTO_KICK && ipCount >= AUTO_KICK_THRESHOLD) {
    banSubject(entry.user, entry.ip);
    entry.action = "AUTO-KICK";
    autoKicked = true;
  }
  return { entry, autoKicked, ipCount };
}

function getIntrusionById(id) {
  const key = String(id || "");
  return INTRUSIONS.find((e) => e.id === key) || null;
}

// Manual KICK from the admin panel: bans both the intrusion's user and IP.
function kickIntrusion(id) {
  const entry = getIntrusionById(id);
  if (!entry) return null;
  banSubject(entry.user, entry.ip);
  entry.action = "KICK";
  return entry;
}

function setAutoKick(enabled) {
  AUTO_KICK = Boolean(enabled);
  return AUTO_KICK;
}

function getAutoKick() {
  return AUTO_KICK;
}

function getBanned() {
  return Array.from(BANNED);
}

// Newest first, capped for transport.
function getIntrusions(limit = 200) {
  const n = Math.max(1, Math.min(MAX_INTRUSIONS, Number(limit) || 200));
  return INTRUSIONS.slice(-n).reverse();
}

module.exports = {
  recordIntrusion,
  getIntrusionById,
  kickIntrusion,
  isBanned,
  setAutoKick,
  getAutoKick,
  getBanned,
  getIntrusions,
  AUTO_KICK_THRESHOLD
};
