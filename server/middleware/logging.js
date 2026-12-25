// Vertex Core — logging middleware.
// Re-exports errorFeed and agentEvents for modular access.

const { logError, getErrors, MAX_ERRORS } = require("../errorFeed");
const { logAgentEvent, getAgentEvents } = require("../agentEvents");
const intrusions = require("../intrusions");

module.exports = { logError, getErrors, MAX_ERRORS, logAgentEvent, getAgentEvents, intrusions };