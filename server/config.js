// Vertex Core — configuration and constants.
// Centralizes all environment variable reads and shared constants.
// No secrets are logged or exposed.

const path = require("path");
const ISOLATED_TEST_MODE = String(process.env.VERTEX_ISOLATION || "").trim() === "1";

// In isolation mode, do NOT load .env (no production credentials)
if (!ISOLATED_TEST_MODE) {
  require("dotenv").config({ path: path.join(__dirname, ".env") });
}

// Supabase
const SUPABASE_URL = (process.env.SUPABASE_URL || "").trim();
const SUPABASE_ANON_KEY = (process.env.SUPABASE_ANON_KEY || "").trim();
const SUPABASE_READY = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

// Admin
const ADMIN_PIN = (process.env.ADMIN_PIN || "").trim();
const ADMIN_PIN_BACKUP = (process.env.ADMIN_PIN_BACKUP || "").trim();
const ADMIN_ENTRY_KEY = (process.env.ADMIN_ENTRY_KEY || "").trim();
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || "revealmabeba02@gmail.com").trim().toLowerCase();

// Credits
const CREDIT_FULFILL_SECRET = (process.env.CREDIT_FULFILL_SECRET || "").trim();
const SUPPORT_FULFILL_SECRET = (process.env.SUPPORT_FULFILL_SECRET || "").trim();
const CREDITS_READY = Boolean(SUPABASE_READY && CREDIT_FULFILL_SECRET);

// AI providers
const FXSYNAPSE_API_KEY = (process.env.FXSYNAPSE_API_KEY || "").trim();
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const OPENCODE_GO_API_KEY = (process.env.OPENCODE_GO_API_KEY || "").trim();
const GROQ_API_KEY = (process.env.GROQ_API_KEY || "").trim();
const ANTHROPIC_API_KEY = (process.env.ANTHROPIC_API_KEY || "").trim();

// Server
const PORT = parseInt(process.env.PORT || "3000", 10);
const NODE_ENV = (process.env.NODE_ENV || "development").trim();

module.exports = {
  ISOLATED_TEST_MODE,
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  SUPABASE_READY,
  ADMIN_PIN,
  ADMIN_PIN_BACKUP,
  ADMIN_ENTRY_KEY,
  ADMIN_EMAIL,
  CREDIT_FULFILL_SECRET,
  SUPPORT_FULFILL_SECRET,
  CREDITS_READY,
  FXSYNAPSE_API_KEY,
  GEMINI_API_KEY,
  OPENCODE_GO_API_KEY,
  GROQ_API_KEY,
  ANTHROPIC_API_KEY,
  PORT,
  NODE_ENV
};