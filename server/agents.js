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
    category: "Operations",
    role: "ops · money · health",
    charter: "Monitors platform health, money signals and errors; reports measured facts only.",
    job: "Hourly report",
    schedule: "Hourly (schedule, not measured)",
    permissions: ["read"]
  },
  {
    id: "002",
    name: "Intel",
    category: "Intelligence",
    role: "strategy · research",
    charter: "Researches markets and drafts evidence-backed briefs; never invents numbers or sources.",
    job: "Daily brief",
    schedule: "Daily 06:00 UTC (schedule, not measured)",
    permissions: ["read", "brief"]
  },
  {
    id: "003",
    name: "Warden",
    category: "Security",
    role: "provider fallback",
    charter: "Guards provider fallback, permissions and security audits; never changes production data.",
    job: "Provider fallback",
    schedule: "On demand (schedule, not measured)",
    permissions: ["switch_provider"]
  },
  {
    id: "004",
    name: "Watchman",
    category: "Monitoring",
    role: "intrusion + market watch",
    charter: "Watches intrusions and market alerts; escalates to the owner and never acts silently.",
    job: "Intrusion watch",
    schedule: "Continuous (schedule, not measured)",
    permissions: ["kick", "ban"]
  },
  {
    id: "q2",
    name: "Q2 Drafts",
    category: "Drafts",
    role: "drafts only",
    charter: "Drafts replies and admin summaries for owner approval; never sends them.",
    job: "Drafts",
    schedule: "On demand (schedule, not measured)",
    permissions: ["draft"]
  },
  {
    id: "q3",
    name: "Q3 Explainer",
    category: "Explainer",
    role: "explain only",
    charter: "Explains scan output in plain language; never gives trade advice.",
    job: "Explainer",
    schedule: "On demand (schedule, not measured)",
    permissions: ["explain"]
  },
  {
    id: "p1",
    name: "P1 Digest",
    category: "Inbox",
    role: "digest only",
    charter: "Summarises the owner inbox; read-only, never sends or deletes mail.",
    job: "Digest",
    schedule: "On demand (schedule, not measured)",
    permissions: ["digest"]
  },
  {
    id: "opencode",
    name: "OpenCode",
    category: "Engineering",
    role: "relay",
    charter: "Advises on code and product through the relay; cannot edit files or deploy.",
    job: "Relay",
    schedule: "On demand (schedule, not measured)",
    permissions: ["relay"]
  },
  {
    id: "support",
    name: "Support",
    category: "Support",
    role: "tickets",
    charter: "Triages support tickets and drafts replies; never contacts customers directly.",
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
