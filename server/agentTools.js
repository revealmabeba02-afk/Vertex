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
  "money_summary": {
    agent: "001",
    description: "Read-only financial summary (credits, orders, revenue)",
    handler: async (params, ctx) => {
      return { note: "Read-only financial summary. Actual data from /api/admin/stats." };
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
    description: "Generate a research brief from market data and growth feed",
    handler: async (params, ctx) => {
      return { note: "Research brief generation. Uses watcher feed + AI text + growth agent." };
    },
    requires: ["read", "brief"]
  },
  "competitor_analysis": {
    agent: "002",
    description: "Analyze competitors and market positioning",
    handler: async (params, ctx) => {
      return { note: "Competitor analysis. Uses growth agent research capabilities." };
    },
    requires: ["read", "brief"]
  },
  "growth_metrics": {
    agent: "002",
    description: "Read growth metrics (scans, users, revenue trends)",
    handler: async (params, ctx) => {
      return { note: "Growth metrics. Reads from /api/admin/stats and /api/admin/analytics." };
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
    description: "Check market watcher status and alerts",
    handler: async (params, ctx) => {
      return { note: "Watcher status. Reads from watcher.feed()." };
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
  listAllTools
};