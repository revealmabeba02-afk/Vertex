// Vertex Core — authentication module.
// Wraps Supabase auth validation and admin email gating.
// Reuses middleware/auth.js for the core functions.

const { requireUser, adminEmailGate, isAdminEmail } = require("../middleware/auth");
const config = require("../config");

// Auth module interface
function getAuthMiddleware() {
  return { requireUser, adminEmailGate, isAdminEmail };
}

function getAdminEmail() {
  return config.ADMIN_EMAIL;
}

function isSupabaseReady() {
  return config.SUPABASE_READY;
}

module.exports = {
  requireUser,
  adminEmailGate,
  isAdminEmail,
  getAuthMiddleware,
  getAdminEmail,
  isSupabaseReady
};