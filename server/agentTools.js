// Vertex Agent Tools — controlled tool registries for each agent.
//
// Each agent has a strict set of allowed tools. Model-generated tool requests
// must be validated by the backend before execution. No unrestricted shell,
// SQL, filesystem, payment, or deployment access.
//
// Tool categories:
//   - read: read-only data access
//   - brief: generate research briefs
//   - switch_provider: change AI provider
//   - kick/ban: intrusion response
//   - draft: create support drafts
//   - explain: explain scan results
//   - digest: email digest
//   - relay: relay messages
//   - tickets: support ticket management
//   - monitor: system monitoring
//   - audit: security audit
//   - research: market research

// Runtime data providers registered by server.js once the live watcher and
// growth agent exist. When a provider is not registered (e.g. an isolated
// script), the tool reports that plainly instead of inventing data.
const RUNTIME = {
  watcherFeed: null,
  growthFeed: null
};

function setRuntimeProviders(providers) {
  if (!providers || typeof providers !== "object") return;
  if (typeof providers.watcherFeed === "function") RUNTIME.watcherFeed = providers.watcherFeed;
  if (typeof providers.growthFeed === "function") RUNTIME.growthFeed = providers.growthFeed;
}

// Tool definitions (name, description, handler, requires)
const TOOL_REGISTRY = {
  // --- 001 Operator tools ---
  "health_check": {
    agent: "001",
    description: "Check server health (uptime, memory, providers)",
    handler: async (params, ctx) => {
      const mem = process.memoryUsage();
      return {
        uptime: Math.round(process.uptime()),
        heapUsedMB: Math.round(mem.heapUsed / 1024 / 1024),
        heapTotalMB: Math.round(mem.heapTotal / 1024 / 1024),
        rssMB: Math.round(mem.rss / 1024 / 1024),
        externalMB: Math.round(mem.external / 1024 / 1024),
        nodeVersion: process.version,
        platform: process.platform
      };
    },
    requires: ["read"]
  },
  "error_summary": {
    agent: "001",
    description: "Summarize recent errors from the error feed",
    handler: async (params, ctx) => {
      const { getErrors } = require("./errorFeed");
      const errors = getErrors(params?.limit || 20);
      const bySource = {};
      const byLevel = { error: 0, warn: 0, info: 0 };
      for (const e of errors) {
        bySource[e.source] = (bySource[e.source] || 0) + 1;
        byLevel[e.level] = (byLevel[e.level] || 0) + 1;
      }
      return {
        total: errors.length,
        byLevel,
        bySource,
        recent: errors.slice(0, 5).map((e) => ({ at: e.at, source: e.source, message: e.message.slice(0, 100) }))
      };
    },
    requires: ["read"]
  },
  "system_status": {
    agent: "001",
    description: "Comprehensive system status (health, memory, providers, agents)",
    handler: async (params, ctx) => {
      const mem = process.memoryUsage();
      const { getAgents } = require("./agents");
      const { getAgentEvents } = require("./agentEvents");
      const events = getAgentEvents(10);
      return {
        uptime: Math.round(process.uptime()),
        memory: {
          heapUsedMB: Math.round(mem.heapUsed / 1024 / 1024),
          heapTotalMB: Math.round(mem.heapTotal / 1024 / 1024),
          rssMB: Math.round(mem.rss / 1024 / 1024)
        },
        agents: getAgents().length,
        recentEvents: events.length,
        nodeVersion: process.version,
        platform: process.platform
      };
    },
    requires: ["read"]
  },

  // --- 002 Intel tools ---
  "research_brief": {
    agent: "002",
    description: "Build a grounded market snapshot from the live watcher feed and growth feed",
    handler: async (params, ctx) => {
      if (typeof RUNTIME.watcherFeed !== "function" && typeof RUNTIME.growthFeed !== "function") {
        return { error: "Live watcher/growth feeds are not available in this runtime." };
      }
      const wf = typeof RUNTIME.watcherFeed === "function" ? RUNTIME.watcherFeed({ limit: 5, full: false }) : null;
      const gf = typeof RUNTIME.growthFeed === "function" ? RUNTIME.growthFeed(3) : null;
      const alerts = (Array.isArray(wf?.alerts) ? wf.alerts : []).slice(0, 5).map((a) => ({
        at: a.at || null,
        symbol: a.symbol || null,
        timeframe: a.timeframe || null,
        severity: a.severity || null,
        title: a.title || "",
        detail: String(a.detail || "").slice(0, 200)
      }));
      const briefs = (Array.isArray(gf?.briefs) ? gf.briefs : []).slice(0, 3).map((b) => ({
        at: b.at || null,
        kind: b.kind || null,
        label: b.label || "",
        text: String(b.text || "").slice(0, 240),
        ungrounded: !!b.ungrounded
      }));
      return {
        at: new Date().toISOString(),
        watcher: wf ? {
          enabled: !!wf.enabled,
          marketOpen: !!wf.marketOpen,
          symbols: Array.isArray(wf.symbols) ? wf.symbols : [],
          ticks: wf.ticks || 0,
          callsToday: wf.callsToday || 0,
          lastError: wf.lastError || null,
          openAlerts: alerts.length,
          alerts
        } : null,
        growth: gf ? {
          ready: !!gf.ready,
          runsToday: gf.runsToday || 0,
          maxRunsPerDay: gf.maxRunsPerDay || 0,
          lastError: gf.lastError || null,
          briefsToday: briefs.length,
          briefs
        } : null,
        summary: "Grounded snapshot built from the live watcher feed and growth feed. Facts only — no forecasts."
      };
    },
    requires: ["read", "brief"]
  },
  "growth_metrics": {
    agent: "002",
    description: "Read growth agent status and today's briefs from the live growth feed",
    handler: async (params, ctx) => {
      if (typeof RUNTIME.growthFeed !== "function") {
        return { error: "Growth feed is not available in this runtime." };
      }
      const gf = RUNTIME.growthFeed(5) || {};
      const briefs = Array.isArray(gf.briefs) ? gf.briefs : [];
      const byKind = {};
      for (const b of briefs) {
        const k = String(b.kind || "other");
        byKind[k] = (byKind[k] || 0) + 1;
      }
      return {
        at: new Date().toISOString(),
        ready: !!gf.ready,
        runsToday: gf.runsToday || 0,
        maxRunsPerDay: gf.maxRunsPerDay || 0,
        lastError: gf.lastError || null,
        briefs: briefs.length,
        byKind,
        latest: briefs.slice(0, 3).map((b) => ({
          at: b.at || null,
          kind: b.kind || null,
          label: b.label || "",
          text: String(b.text || "").slice(0, 200),
          ungrounded: !!b.ungrounded,
          sources: Array.isArray(b.sources) ? b.sources.length : 0
        }))
      };
    },
    requires: ["read", "brief"]
  },

  // --- 003 Warden tools ---
  "provider_status": {
    agent: "003",
    description: "Check AI provider health and fallback status",
    handler: async (params, ctx) => {
      try {
        const aiText = require("./aiText");
        return { status: aiText.providerStatus(), usage: aiText.providerUsage() };
      } catch (err) {
        return { error: "Could not read provider status: " + err.message };
      }
    },
    requires: ["switch_provider"]
  },
  "switch_provider": {
    agent: "003",
    description: "Switch to a fallback AI provider",
    handler: async (params, ctx) => {
      return { note: "Provider switch logged. Actual switching is automatic in aiText.js." };
    },
    requires: ["switch_provider"]
  },
  "security_audit": {
    agent: "003",
    description: "Inspect security events, permissions, and RLS policies",
    handler: async (params, ctx) => {
      const intrusions = require("./intrusions");
      const { getErrors } = require("./errorFeed");
      return {
        intrusions: intrusions.getIntrusions(50).length,
        banned: intrusions.getBanned().length,
        autoKick: intrusions.getAutoKick(),
        errors: getErrors(50).length
      };
    },
    requires: ["switch_provider"]
  },
  "permission_check": {
    agent: "003",
    description: "Validate agent permissions and security boundaries",
    handler: async (params, ctx) => {
      const engine = require("./agentEngine");
      const agents = require("./agents");
      const results = [];
      for (const a of agents.getAgents()) {
        for (const action of ["deploy", "sql", "payment", "kick", "ban", "switch_provider"]) {
          const check = engine.checkPermission(a.id, action);
          results.push({ agent: a.id, action, allowed: check.allowed, reason: check.reason });
        }
      }
      return { checks: results };
    },
    requires: ["switch_provider"]
  },

  // --- 004 Watchman tools ---
  "intrusion_check": {
    agent: "004",
    description: "Check intrusion feed and banned list",
    handler: async (params, ctx) => {
      const intrusions = require("./intrusions");
      return {
        count: intrusions.getIntrusions(200).length,
        bannedCount: intrusions.getBanned().length,
        autoKick: intrusions.getAutoKick(),
        recent: intrusions.getIntrusions(5).map((i) => ({ at: i.at, ip: i.ip, reason: i.reason, action: i.action }))
      };
    },
    requires: ["kick", "ban"]
  },
  "kick_user": {
    agent: "004",
    description: "Ban a user/IP (requires admin approval)",
    handler: async (params, ctx) => {
      return { note: "Kick request logged. Actual ban requires admin approval via /api/admin/intrusions/:id/kick." };
    },
    requires: ["kick", "ban"]
  },
  "watch_status": {
    agent: "004",
    description: "Check the live market watcher status, symbols and recent alerts",
    handler: async (params, ctx) => {
      if (typeof RUNTIME.watcherFeed !== "function") {
        return { error: "Watcher feed is not available in this runtime." };
      }
      const wf = RUNTIME.watcherFeed({ limit: 5, full: false }) || {};
      return {
        at: new Date().toISOString(),
        enabled: !!wf.enabled,
        marketOpen: !!wf.marketOpen,
        intervalMinutes: wf.intervalMinutes != null ? wf.intervalMinutes : null,
        symbols: Array.isArray(wf.symbols) ? wf.symbols : [],
        timeframes: Array.isArray(wf.timeframes) ? wf.timeframes : [],
        lastTickAt: wf.lastTickAt || null,
        nextTickAt: wf.nextTickAt || null,
        callsToday: wf.callsToday || 0,
        maxCallsPerDay: wf.maxCallsPerDay || 0,
        ticks: wf.ticks || 0,
        lastError: wf.lastError || null,
        alerts: (Array.isArray(wf.alerts) ? wf.alerts : []).slice(0, 5).map((a) => ({
          at: a.at || null,
          symbol: a.symbol || null,
          severity: a.severity || null,
          title: a.title || ""
        }))
      };
    },
    requires: ["kick", "ban"]
  },
  "alert_summary": {
    agent: "004",
    description: "Summarize recent alerts and incidents",
    handler: async (params, ctx) => {
      const { getErrors } = require("./errorFeed");
      const intrusions = require("./intrusions");
      return {
        errors: getErrors(20).length,
        intrusions: intrusions.getIntrusions(20).length,
        banned: intrusions.getBanned().length
      };
    },
    requires: ["kick", "ban"]
  },

  // --- Shared read-only tools ---
  // --- Sub-agent role tools (read-only / draft only, never send or contact) ---

  "draft_summary": {
    agent: "q2",
    description: "Draft an admin summary from recent agent events and errors (draft only, never sent)",
    handler: async (params, ctx) => {
      const { getAgentEvents } = require("./agentEvents");
      const { getErrors } = require("./errorFeed");
      const events = (getAgentEvents(20) || []).slice(0, 20);
      const errors = (getErrors(20) || []).slice(0, 20);
      const failed = events.filter((e) => !e.ok);
      const lines = [];
      lines.push(`Draft admin summary (${new Date().toISOString()})`);
      lines.push(`Events: ${events.length} total, ${failed.length} failed.`);
      if (failed.length) lines.push(`Failed agents: ${[...new Set(failed.map((e) => e.agent))].join(", ")}.`);
      if (errors.length) lines.push(`Recent errors: ${errors.length} (${errors.filter((e) => e.level === "error").length} errors, ${errors.filter((e) => e.level === "warn").length} warnings).`);
      if (!events.length && !errors.length) lines.push("No activity recorded yet.");
      lines.push("NOTE: draft only — owner must review and approve before sending.");
      return { draft: lines.join(" "), events: events.length, errors: errors.length, failed: failed.length, approvalRequired: true };
    },
    requires: ["draft"]
  },

  "explain_status": {
    agent: "q3",
    description: "Explain current agent and system status in plain language (no trade advice)",
    handler: async (params, ctx) => {
      const { getAgents } = require("./agents");
      const { getAgentEvents } = require("./agentEvents");
      const { getErrors } = require("./errorFeed");
      const agents = getAgents();
      const events = getAgentEvents(10) || [];
      const errors = getErrors(10) || [];
      const connected = agents.filter((a) => true).length;
      const lines = [];
      lines.push(`Plain-language status (${new Date().toISOString()}):`);
      lines.push(`${agents.length} agents are registered. ${events.length} recent events recorded, ${errors.length} recent errors/warnings.`);
      const recentFailures = events.filter((e) => !e.ok).map((e) => e.agent);
      if (recentFailures.length) lines.push(`Agents with recent failures: ${[...new Set(recentFailures)].join(", ")}.`);
      else lines.push("No agent failures in the recent event window.");
      lines.push("This is a status explanation only — not trading or financial advice.");
      return { explanation: lines.join(" "), agents: agents.length, events: events.length, errors: errors.length, adviceGiven: false };
    },
    requires: ["explain"]
  },

  "digest_summary": {
    agent: "p1",
    description: "Build a read-only digest of recent agent activity and errors (never sends or deletes)",
    handler: async (params, ctx) => {
      const { getAgentEvents } = require("./agentEvents");
      const { getErrors } = require("./errorFeed");
      const events = getAgentEvents(40) || [];
      const errors = getErrors(40) || [];
      const byAgent = {};
      for (const e of events) {
        const k = e.agent || "unknown";
        if (!byAgent[k]) byAgent[k] = { ok: 0, fail: 0 };
        if (e.ok) byAgent[k].ok++; else byAgent[k].fail++;
      }
      return {
        at: new Date().toISOString(),
        events: events.length,
        errors: errors.length,
        byAgent,
        latestErrors: errors.slice(0, 5).map((e) => ({ level: e.level, source: e.source, message: String(e.message || "").slice(0, 160), at: e.at })),
        readOnly: true,
        sendsNothing: true
      };
    },
    requires: ["digest"]
  },

  "relay_status": {
    agent: "opencode",
    description: "Relay current agent/engine status (read-only, cannot edit files or deploy)",
    handler: async (params, ctx) => {
      const { getAgents } = require("./agents");
      const engine = require("./agentEngine");
      const status = engine.getEngineStatus ? engine.getEngineStatus() : {};
      return {
        at: new Date().toISOString(),
        agents: getAgents().map((a) => ({ id: a.id, name: a.name, permissions: a.permissions })),
        engine: { tasks: status.taskQueue ? status.taskQueue.length : 0, perf: status.perf ? Object.keys(status.perf).length : 0 },
        readOnly: true,
        canEditFiles: false,
        canDeploy: false
      };
    },
    requires: ["relay"]
  },

  "ticket_triage": {
    agent: "support",
    description: "Triage recent errors and intrusions into a support summary (never contacts customers)",
    handler: async (params, ctx) => {
      const { getErrors } = require("./errorFeed");
      const intrusions = require("./intrusions");
      const errors = (getErrors(30) || []).slice(0, 30);
      const recentIntrusions = (typeof intrusions.getIntrusions === "function" ? intrusions.getIntrusions(20) : []) || [];
      return {
        at: new Date().toISOString(),
        errors: errors.length,
        intrusions: recentIntrusions.length,
        highSeverity: recentIntrusions.filter((i) => i.severity === "high" || i.severity === "critical").length,
        topErrors: errors.slice(0, 5).map((e) => ({ level: e.level, source: e.source, message: String(e.message || "").slice(0, 160) })),
        contactsCustomers: false,
        approvalRequired: true
      };
    },
    requires: ["tickets"]
  },

  "agent_status": {
    agent: "*",
    description: "Get status of all agents",
    handler: async (params, ctx) => {
      const { getAgents } = require("./agents");
      return { agents: getAgents() };
    },
    requires: []
  },
  "agent_events": {
    agent: "*",
    description: "Get recent agent events",
    handler: async (params, ctx) => {
      const { getAgentEvents } = require("./agentEvents");
      return { events: getAgentEvents(params?.limit || 20) };
    },
    requires: []
  },
  "engine_status": {
    agent: "*",
    description: "Get agent engine status (memory, tasks, audit)",
    handler: async (params, ctx) => {
      const engine = require("./agentEngine");
      return engine.getEngineStatus();
    },
    requires: []
  }
};

// Get tools available to a specific agent
function getToolsForAgent(agentId) {
  return Object.entries(TOOL_REGISTRY)
    .filter(([name, tool]) => tool.agent === agentId || tool.agent === "*")
    .map(([name, tool]) => ({ name, description: tool.description, requires: tool.requires }));
}

// Validate and execute a tool request
async function executeTool(toolName, params, agentId, ctx) {
  const tool = TOOL_REGISTRY[toolName];
  if (!tool) {
    return { error: `Unknown tool: ${toolName}` };
  }
  if (tool.agent !== "*" && tool.agent !== agentId) {
    return { error: `Tool ${toolName} not available to agent ${agentId}` };
  }
  // Validate permissions
  const { getAgentById } = require("./agents");
  const agent = getAgentById(agentId);
  if (!agent) {
    return { error: `Unknown agent: ${agentId}` };
  }
  const hasPermission = tool.requires.every((r) => agent.permissions.includes(r));
  if (!hasPermission) {
    return { error: `Agent ${agentId} lacks required permissions: ${tool.requires.join(", ")}` };
  }
  try {
    const result = await tool.handler(params || {}, ctx || {});
    return { ok: true, result };
  } catch (err) {
    return { error: `Tool execution failed: ${err.message}` };
  }
}

// List all tools
function listAllTools() {
  return Object.entries(TOOL_REGISTRY).map(([name, tool]) => ({
    name,
    agent: tool.agent,
    description: tool.description,
    requires: tool.requires
  }));
}

module.exports = {
  TOOL_REGISTRY,
  getToolsForAgent,
  executeTool,
  listAllTools,
  setRuntimeProviders
};