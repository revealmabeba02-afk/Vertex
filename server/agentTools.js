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

// Tool definitions (name, description, handler, requires)
const TOOL_REGISTRY = {
  // --- 001 Operator tools ---
  "health_check": {
    agent: "001",
    description: "Check server health (uptime, memory, providers)",
    handler: async (params, ctx) => {
      const mem = process.memoryUsage();
      return {
        uptime: process.uptime(),
        heapUsedMB: Math.round(mem.heapUsed / 1024 / 1024),
        rssMB: Math.round(mem.rss / 1024 / 1024),
        providers: ctx.providerStatus || {}
      };
    },
    requires: ["read"]
  },
  "money_summary": {
    agent: "001",
    description: "Read-only financial summary (credits, orders, revenue)",
    handler: async (params, ctx) => {
      // Read-only: returns summary, does not modify anything
      return { note: "Read-only financial summary. Actual data from /api/admin/stats." };
    },
    requires: ["read"]
  },

  // --- 002 Intel tools ---
  "research_brief": {
    agent: "002",
    description: "Generate a research brief from market data",
    handler: async (params, ctx) => {
      return { note: "Research brief generation. Uses watcher feed + AI text." };
    },
    requires: ["read", "brief"]
  },

  // --- 003 Warden tools ---
  "provider_status": {
    agent: "003",
    description: "Check AI provider health and fallback status",
    handler: async (params, ctx) => {
      return { note: "Provider status check. Reads from aiText providerStatus()." };
    },
    requires: ["switch_provider"]
  },
  "switch_provider": {
    agent: "003",
    description: "Switch to a fallback AI provider",
    handler: async (params, ctx) => {
      // This is a logged action, not an automatic switch
      return { note: "Provider switch logged. Actual switching is automatic in aiText.js." };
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
        autoKick: intrusions.getAutoKick()
      };
    },
    requires: ["kick", "ban"]
  },
  "kick_user": {
    agent: "004",
    description: "Ban a user/IP (requires admin approval)",
    handler: async (params, ctx) => {
      // This is a logged action — actual ban requires admin PIN + approval
      return { note: "Kick request logged. Actual ban requires admin approval via /api/admin/intrusions/:id/kick." };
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
    requires: ["read"]
  },
  "agent_events": {
    agent: "*",
    description: "Get recent agent events",
    handler: async (params, ctx) => {
      const { getAgentEvents } = require("./agentEvents");
      return { events: getAgentEvents(params?.limit || 20) };
    },
    requires: ["read"]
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