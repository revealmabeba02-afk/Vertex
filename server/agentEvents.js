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

const AGENT_EVENTS = [];
const MAX_EVENTS = 300;

function logAgentEvent(agent, ok, text) {
  try {
    AGENT_EVENTS.push({
      at: new Date().toISOString(),
      agent: String(agent || "system"),
      ok: ok !== false,
      text: String(text || "").slice(0, 300)
    });
    if (AGENT_EVENTS.length > MAX_EVENTS) {
      AGENT_EVENTS.splice(0, AGENT_EVENTS.length - MAX_EVENTS);
    }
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
