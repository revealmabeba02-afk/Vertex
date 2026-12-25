// Vertex Core — credits module.
// Wraps credit balance, orders, and payment handling.
// In production, these delegate to the monolith's Supabase RPCs.
// In isolation mode, returns empty/safe defaults.

const config = require("../config");

function isCreditsReady() {
  return config.CREDITS_READY;
}

function getCreditsStatus() {
  return {
    ready: config.CREDITS_READY,
    supabaseReady: config.SUPABASE_READY,
    fulfillSecretSet: Boolean(config.CREDIT_FULFILL_SECRET)
  };
}

module.exports = {
  isCreditsReady,
  getCreditsStatus
};