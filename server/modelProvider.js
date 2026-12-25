// Vertex Model Provider — local AI capability adapter.
//
// Supports Ollama as a free local provider. Designed to be added to the
// aiText.js provider chain as a fallback before NoTrack.
//
// Configuration (environment variables):
//   OLLAMA_ENABLED=true          — enable Ollama provider
//   OLLAMA_BASE_URL=http://127.0.0.1:11434  — Ollama API URL
//   OLLAMA_MODEL=qwen3:4b       — model to use (default: qwen3:4b)
//   OLLAMA_TIMEOUT_MS=30000     — request timeout
//
// Hardware suitability check:
//   - Minimum 4 GB free RAM for qwen3:4b
//   - CPU-only inference (no GPU required, but slower)
//   - Model must be pulled via `ollama pull qwen3:4b` before use

const OLLAMA_ENABLED = String(process.env.OLLAMA_ENABLED || "").trim() === "true";
const OLLAMA_BASE_URL = (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").trim();
const OLLAMA_MODEL = (process.env.OLLAMA_MODEL || "qwen3:4b").trim();
const OLLAMA_TIMEOUT_MS = parseInt(process.env.OLLAMA_TIMEOUT_MS || "30000", 10);

let _ollamaAvailable = false;
let _ollamaModels = [];
let _lastHealthCheck = 0;
const HEALTH_CHECK_INTERVAL_MS = 60000; // Re-check every 60s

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
    // Check if configured model is available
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

module.exports = {
  OLLAMA_ENABLED,
  OLLAMA_BASE_URL,
  OLLAMA_MODEL,
  OLLAMA_TIMEOUT_MS,
  checkOllamaHealth,
  callOllama,
  hasOllama,
  ollamaStatus
};