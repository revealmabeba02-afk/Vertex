// Vertex Core — health module.
// Wraps health checks, status, provider status.

const config = require("../config");

function getHealth() {
  return {
    ok: true,
    provider: "vertex-feed",
    accounts: config.SUPABASE_READY,
    credits: config.CREDITS_READY,
    commit: (process.env.RENDER_GIT_COMMIT || "").slice(0, 7) || null,
    uptimeSec: Math.round(process.uptime()),
    nodeVersion: process.version
  };
}

module.exports = {
  getHealth
};