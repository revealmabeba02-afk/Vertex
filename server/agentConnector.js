// Vertex Agent Connector — wires agents to model provider and tool registries.
//
// Connects the four existing agents (001-004) to:
//   - Model provider (Ollama local, or existing cloud providers)
//   - Controlled tool registries (agentTools.js)
//   - Shared event history (agentEvents.js)
//   - Intrusion tracking (intrusions.js)
//
// All model-generated tool requests are validated by the backend before execution.
// No unrestricted shell, SQL, filesystem, payment, or deployment access.

const { logAgentEvent } = require("./agentEvents");
const { getAgentById } = require("./agents");
const { executeTool, getToolsForAgent, listAllTools } = require("./agentTools");
const modelProvider = require("./modelProvider");

// Agent connection state
const AGENT_CONNECTIONS = {};

// Connect an agent to the system
function connectAgent(agentId) {
  const agent = getAgentById(agentId);
  if (!agent) return { error: `Unknown agent: ${agentId}` };

  AGENT_CONNECTIONS[agentId] = {
    connected: true,
    connectedAt: new Date().toISOString(),
    tools: getToolsForAgent(agentId),
    modelProvider: null // Set when model is available
  };

  logAgentEvent(agentId, true, `Agent connected with ${AGENT_CONNECTIONS[agentId].tools.length} tools`);
  return { ok: true, agent: agentId, tools: AGENT_CONNECTIONS[agentId].tools };
}

// Disconnect an agent
function disconnectAgent(agentId) {
  if (AGENT_CONNECTIONS[agentId]) {
    AGENT_CONNECTIONS[agentId].connected = false;
    logAgentEvent(agentId, true, "Agent disconnected");
  }
  return { ok: true, agent: agentId };
}

// Execute a tool for an agent (validated)
async function runAgentTool(agentId, toolName, params) {
  const conn = AGENT_CONNECTIONS[agentId];
  if (!conn || !conn.connected) {
    return { error: `Agent ${agentId} is not connected` };
  }

  const result = await executeTool(toolName, params, agentId, {
    agentId,
    connectedAt: conn.connectedAt
  });

  // Log the tool execution as an agent event
  logAgentEvent(agentId, !result.error, `Tool ${toolName}: ${result.error || "OK"}`, null);

  return result;
}

function isAgentConnected(agentId) {
  const key = String(agentId || "").toLowerCase();
  return !!(AGENT_CONNECTIONS[key] && AGENT_CONNECTIONS[key].connected);
}

// Get agent connection status
function getAgentConnectionStatus() {
  const { getAgents } = require("./agents");
  const agents = getAgents();
  return agents.map((a) => {
    const conn = AGENT_CONNECTIONS[a.id];
    const tools = conn?.tools || [];
    return {
      id: a.id,
      name: a.name,
      role: a.role,
      connected: !!(conn && conn.connected),
      connectedAt: conn?.connectedAt || null,
      toolCount: tools.length,
      tools: tools.map((t) => t.name),
      toolDetails: tools.map((t) => ({ name: t.name, description: t.description, requires: t.requires }))
    };
  });
}

// Connect all nine agents (4 main + 5 sub-agents)
function connectAllAgents() {
  const results = [];
  for (const id of ["001", "002", "003", "004", "q2", "q3", "p1", "opencode", "support"]) {
    results.push(connectAgent(id));
  }
  return results;
}

// Connect only the four main agents (backward compat)
function connectMainAgents() {
  const results = [];
  for (const id of ["001", "002", "003", "004"]) {
    results.push(connectAgent(id));
  }
  return results;
}

// Model provider health check
async function checkModelProvider() {
  return await modelProvider.checkOllamaHealth();
}

// Get full system status
async function getSystemStatus() {
  const modelHealth = await checkModelProvider();
  return {
    agents: getAgentConnectionStatus(),
    modelProvider: modelHealth,
    tools: listAllTools().length,
    timestamp: new Date().toISOString()
  };
}

module.exports = {
  connectAgent,
  disconnectAgent,
  isAgentConnected,
  runAgentTool,
  getAgentConnectionStatus,
  connectAllAgents,
  connectMainAgents,
  checkModelProvider,
  getSystemStatus,
  AGENT_CONNECTIONS
};