// Declared roles for the nine Vertex agents.
//
// This is the single source of truth for /api/admin/agent-roles and for the
// job definitions built by /api/admin/agent-jobs. It describes declared roles,
// schedules and permissions only — never measured runs, durations or results.
// Live activity comes exclusively from server/agentEvents.js.

const AGENTS = Object.freeze([
  {
    id: "001",
    name: "Operator",
    role: "ops · money · health",
    job: "Hourly report",
    schedule: "Hourly (schedule, not measured)",
    permissions: ["read"]
  },
  {
    id: "002",
    name: "Strategist",
    role: "strategy · research",
    job: "Daily brief",
    schedule: "Daily 06:00 UTC (schedule, not measured)",
    permissions: ["read", "brief"]
  },
  {
    id: "003",
    name: "Warden",
    role: "provider fallback",
    job: "Provider fallback",
    schedule: "On demand (schedule, not measured)",
    permissions: ["switch_provider"]
  },
  {
    id: "004",
    name: "Watcher",
    role: "intrusion watch",
    job: "Intrusion watch",
    schedule: "Continuous (schedule, not measured)",
    permissions: ["kick", "ban"]
  },
  {
    id: "q2",
    name: "Q2 Drafts",
    role: "drafts only",
    job: "Drafts",
    schedule: "On demand (schedule, not measured)",
    permissions: ["draft"]
  },
  {
    id: "q3",
    name: "Q3 Explainer",
    role: "explain only",
    job: "Explainer",
    schedule: "On demand (schedule, not measured)",
    permissions: ["explain"]
  },
  {
    id: "p1",
    name: "P1 Digest",
    role: "digest only",
    job: "Digest",
    schedule: "On demand (schedule, not measured)",
    permissions: ["digest"]
  },
  {
    id: "opencode",
    name: "OpenCode",
    role: "relay",
    job: "Relay",
    schedule: "On demand (schedule, not measured)",
    permissions: ["relay"]
  },
  {
    id: "support",
    name: "Support",
    role: "tickets",
    job: "Tickets",
    schedule: "On demand (schedule, not measured)",
    permissions: ["tickets"]
  }
]);

function getAgents() {
  return AGENTS.map((a) => ({ ...a, permissions: a.permissions.slice() }));
}

function getAgentById(id) {
  const key = String(id || "").toLowerCase();
  const found = AGENTS.find((a) => a.id.toLowerCase() === key);
  return found ? { ...found, permissions: found.permissions.slice() } : null;
}

module.exports = { AGENTS, getAgents, getAgentById };
