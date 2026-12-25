// One ring buffer of what the hunters actually did.
//
// It lives in its own module because two parts of the server write to it: the
// scheduler in server.js (001's hourly report, 002's daily brief, Q2's test)
// and the text engine in aiText.js (003 taking over when a provider fails).
// A shared module is what lets Warden appear on /brain at the moment it steps
// in, instead of the engine keeping a private counter nobody can see.
//
// Deliberately in memory: this is a live view for the owner, not an audit
// trail, and it resets on deploy rather than pretending to be permanent.
//
// OPTIONAL LOCAL PERSISTENCE (development only, safe, no production writes):
// Set AGENT_EVENTS_PERSIST=local to persist events to a local JSON file
// (server/.agent-events.local.json). This is never enabled in production
// (Render sets AGENT_EVENTS_PERSIST only if explicitly configured; default is off).
// Production persistence requires a Supabase migration (see
// docs/AGENT_EVENT_PERSISTENCE_DESIGN.md) and owner approval.

const fs = require("fs");
const path = require("path");

const AGENT_EVENTS = [];
const MAX_EVENTS = 300;

const PERSIST_LOCAL = process.env.AGENT_EVENTS_PERSIST === "local";
const PERSIST_FILE = path.join(__dirname, ".agent-events.local.json");

// Load persisted events on startup (local mode only)
if (PERSIST_LOCAL) {
  try {
    if (fs.existsSync(PERSIST_FILE)) {
      const raw = JSON.parse(fs.readFileSync(PERSIST_FILE, "utf8"));
      if (Array.isArray(raw)) {
        const recent = raw.slice(-MAX_EVENTS);
        AGENT_EVENTS.push(...recent);
        console.log(`[agentEvents] Loaded ${recent.length} persisted events from local file`);
      }
    }
  } catch (err) {
    console.error("[agentEvents] Could not load persisted events:", err.message);
  }
}

function persistLocal() {
  if (!PERSIST_LOCAL) return;
  try {
    fs.writeFileSync(PERSIST_FILE, JSON.stringify(AGENT_EVENTS), { mode: 0o600 });
  } catch (err) {
    console.error("[agentEvents] Could not persist events:", err.message);
  }
}

// `ms` is optional and only set where a duration is actually measured. A
// missing duration must read as "not measured", never as zero seconds.
function logAgentEvent(agent, ok, text, ms) {
  try {
    const event = {
      at: new Date().toISOString(),
      agent: String(agent || "system"),
      ok: ok !== false,
      text: String(text || "").slice(0, 300)
    };
    if (Number.isFinite(ms) && ms >= 0) event.ms = Math.round(ms);
    AGENT_EVENTS.push(event);
    if (AGENT_EVENTS.length > MAX_EVENTS) {
      AGENT_EVENTS.splice(0, AGENT_EVENTS.length - MAX_EVENTS);
    }
    persistLocal();
  } catch {
    // Logging must never be able to break a real answer.
  }
}

// Newest first, already capped for transport.
function getAgentEvents(limit = 80) {
  const n = Math.max(1, Math.min(MAX_EVENTS, Number(limit) || 80));
  return AGENT_EVENTS.slice(-n).reverse();
}

module.exports = { logAgentEvent, getAgentEvents };