// Vertex Core — agent module.
// Re-exports agent definitions, events, intrusions, and routes.

const { getAgents, getAgentById } = require("../agents");
const { logAgentEvent, getAgentEvents } = require("../agentEvents");
const intrusions = require("../intrusions");
const agentsRoutes = require("../agentsRoutes");

module.exports = {
  getAgents,
  getAgentById,
  logAgentEvent,
  getAgentEvents,
  intrusions,
  registerRoutes: agentsRoutes
};