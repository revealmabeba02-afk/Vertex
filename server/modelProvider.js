// Vertex Model Provider — multi-provider AI adapter.
//
// Supports multiple free/paid providers with fallback chain:
//   1. Ollama (local, free) — preferred when available
//   2. Groq (free tier) — fast, OpenAI-compatible
//   3. Gemini (free tier) — Google's model
//   4. Anthropic (paid) — high quality
//   5. NoTrack (deterministic) — always available
//
// Configuration (environment variables):
//   OLLAMA_ENABLED=true          — enable Ollama provider
//   OLLAMA_BASE_URL=http://127.0.0.1:11434  — Ollama API URL
//   OLLAMA_MODEL=qwen3:1.7b     — model to use
//   OLLAMA_TIMEOUT_MS=30000     — request timeout
//   GROQ_API_KEY=...            — Groq API key (free tier)
//   GEMINI_API_KEY=...          — Gemini API key (free tier)
//   ANTHROPIC_API_KEY=...       — Anthropic API key (paid)
//
// Hardware suitability (Ollama):
//   - Minimum 4 GB free RAM for qwen3:1.7b
//   - CPU-only inference (no GPU required, but slower)
//   - Model must be pulled via `ollama pull qwen3:1.7b` before use

const OLLAMA_ENABLED = String(process.env.OLLAMA_ENABLED || "").trim() === "true";
const OLLAMA_BASE_URL = (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").trim();
const OLLAMA_MODEL = (process.env.OLLAMA_MODEL || "qwen3:1.7b").trim();
const OLLAMA_TIMEOUT_MS = parseInt(process.env.OLLAMA_TIMEOUT_MS || "30000", 10);

const GROQ_API_KEY = (process.env.GROQ_API_KEY || "").trim();
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const ANTHROPIC_API_KEY = (process.env.ANTHROPIC_API_KEY || "").trim();

let _ollamaAvailable = false;
let _ollamaModels = [];
let _lastHealthCheck = 0;
const HEALTH_CHECK_INTERVAL_MS = 60000;

async function checkOllamaHealth() {
  const now = Date.now();
  if (now - _lastHealthCheck < HEALTH_CHECK_INTERVAL_MS && _lastHealthCheck > 0) {
    const modelAvailable = _ollamaModels.some((m) => m === OLLAMA_MODEL || m.startsWith(OLLAMA_MODEL.split(":")[0]));
    return { available: _ollamaAvailable, models: _ollamaModels, modelAvailable, configuredModel: OLLAMA_MODEL };
  }
  _lastHealthCheck = now;
  try {
    const r = await fetch(`${OLLAMA_BASE_URL}/api/tags`, {
      signal: AbortSignal.timeout(5000)
    });
    if (!r.ok) {
      _ollamaAvailable = false;
      _ollamaModels = [];
      return { available: false, models: [], error: `HTTP ${r.status}` };
    }
    const data = await r.json();
    _ollamaModels = (data.models || []).map((m) => m.name);
    _ollamaAvailable = _ollamaModels.length > 0;
    const modelAvailable = _ollamaModels.some((m) => m === OLLAMA_MODEL || m.startsWith(OLLAMA_MODEL.split(":")[0]));
    return { available: _ollamaAvailable, models: _ollamaModels, modelAvailable, configuredModel: OLLAMA_MODEL };
  } catch (err) {
    _ollamaAvailable = false;
    _ollamaModels = [];
    return { available: false, models: [], error: err.message };
  }
}

async function callOllama(settings) {
  const health = await checkOllamaHealth();
  if (!health.available) {
    throw new Error("Ollama not available: " + (health.error || "no models"));
  }
  if (!health.modelAvailable) {
    throw new Error(`Configured model "${OLLAMA_MODEL}" not found. Available: ${health.models.join(", ") || "none"}. Run: ollama pull ${OLLAMA_MODEL}`);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), OLLAMA_TIMEOUT_MS);

  try {
    const r = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        messages: [
          ...(settings.system ? [{ role: "system", content: settings.system }] : []),
          ...settings.messages
        ],
        stream: false,
        think: false,
        options: {
          temperature: settings.temperature || 0.4,
          num_predict: Math.max(settings.maxTokens || 400, 200)
        }
      }),
      signal: controller.signal
    });

    if (!r.ok) {
      const text = await r.text().catch(() => "");
      throw new Error(`Ollama HTTP ${r.status}: ${text.slice(0, 200)}`);
    }

    const data = await r.json();
    const text = data?.message?.content || data?.message?.thinking || data?.response || "";
    if (!text) throw new Error("Ollama returned empty response");
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

async function callGroq(settings) {
  if (!GROQ_API_KEY) throw new Error("Groq API key not configured");
  const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${GROQ_API_KEY}`
    },
    body: JSON.stringify({
      model: "llama-3.3-70b-versatile",
      messages: [
        ...(settings.system ? [{ role: "system", content: settings.system }] : []),
        ...settings.messages
      ],
      max_tokens: settings.maxTokens || 400,
      temperature: settings.temperature || 0.4
    }),
    signal: AbortSignal.timeout(30000)
  });
  if (!r.ok) {
    const text = await r.text().catch(() => "");
    throw new Error(`Groq HTTP ${r.status}: ${text.slice(0, 200)}`);
  }
  const data = await r.json();
  const text = data?.choices?.[0]?.message?.content || "";
  if (!text) throw new Error("Groq returned empty response");
  return text;
}

async function callGemini(settings) {
  if (!GEMINI_API_KEY) throw new Error("Gemini API key not configured");
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${GEMINI_API_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: settings.messages.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }]
      })),
      systemInstruction: settings.system ? { parts: [{ text: settings.system }] } : undefined,
      generationConfig: {
        maxOutputTokens: settings.maxTokens || 400,
        temperature: settings.temperature || 0.4
      }
    }),
    signal: AbortSignal.timeout(30000)
  });
  if (!r.ok) {
    const text = await r.text().catch(() => "");
    throw new Error(`Gemini HTTP ${r.status}: ${text.slice(0, 200)}`);
  }
  const data = await r.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
  if (!text) throw new Error("Gemini returned empty response");
  return text;
}

function hasOllama() {
  return OLLAMA_ENABLED;
}

function ollamaStatus() {
  return {
    enabled: OLLAMA_ENABLED,
    baseUrl: OLLAMA_BASE_URL,
    model: OLLAMA_MODEL,
    available: _ollamaAvailable,
    models: _ollamaModels,
    timeoutMs: OLLAMA_TIMEOUT_MS
  };
}

function hasGroq() {
  return Boolean(GROQ_API_KEY);
}

function hasGemini() {
  return Boolean(GEMINI_API_KEY);
}

function hasAnthropic() {
  return Boolean(ANTHROPIC_API_KEY);
}

function modelProviderStatus() {
  return {
    ollama: { enabled: OLLAMA_ENABLED, available: _ollamaAvailable, models: _ollamaModels, model: OLLAMA_MODEL },
    groq: { configured: Boolean(GROQ_API_KEY) },
    gemini: { configured: Boolean(GEMINI_API_KEY) },
    anthropic: { configured: Boolean(ANTHROPIC_API_KEY) }
  };
}

// Unified call function — tries providers in order
async function call(settings) {
  const errors = [];

  // 1. Ollama (local, free)
  if (OLLAMA_ENABLED) {
    try {
      return { text: await callOllama(settings), provider: "ollama" };
    } catch (err) {
      errors.push("ollama: " + err.message);
    }
  }

  // 2. Groq (free tier)
  if (GROQ_API_KEY) {
    try {
      return { text: await callGroq(settings), provider: "groq" };
    } catch (err) {
      errors.push("groq: " + err.message);
    }
  }

  // 3. Gemini (free tier)
  if (GEMINI_API_KEY) {
    try {
      return { text: await callGemini(settings), provider: "gemini" };
    } catch (err) {
      errors.push("gemini: " + err.message);
    }
  }

  throw new Error("No AI provider available: " + errors.join(" | "));
}

module.exports = {
  OLLAMA_ENABLED,
  OLLAMA_BASE_URL,
  OLLAMA_MODEL,
  OLLAMA_TIMEOUT_MS,
  checkOllamaHealth,
  callOllama,
  hasOllama,
  ollamaStatus,
  callGroq,
  callGemini,
  hasGroq,
  hasGemini,
  hasAnthropic,
  modelProviderStatus,
  call
};