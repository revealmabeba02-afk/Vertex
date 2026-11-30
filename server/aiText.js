// One text engine for every AI feature that isn't chart vision.
//
// Vertex had five separate copies of the same Anthropic fetch: support
// triage, feedback acknowledgements, scan explanation, the admin briefing,
// the two Q2 insight reports and the Q2 chat itself. When the Anthropic
// balance hit zero, all of them went quiet at once — the product was
// advertising an assistant that could not answer.
//
// This module makes provider a detail, not a feature. Gemini (free tier) is
// tried first; Anthropic is used only if Gemini is unavailable. Callers get
// the same thing they always got: a string, or null if nothing could answer.
//
// The Gemini model list is a fallback chain for the same reason as vision:
// Google retires dated models for new keys and the alias 503s under load.

const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const ANTHROPIC_API_KEY = (process.env.ANTHROPIC_API_KEY || "").trim();
const OPENCODE_GO_API_KEY = (process.env.OPENCODE_GO_API_KEY || "").trim();
const OPENCODE_GO_MODEL = (process.env.OPENCODE_GO_MODEL || "deepseek-v4.1-flash").trim();

// NoTrack: OpenAI-compatible, text only, prepaid per token (~$0.15 per 1M in,
// $0.50 per 1M out). It sits LAST in the chain on purpose — Gemini's free tier
// costs nothing when it answers, so paying NoTrack only happens when the free
// tier and Claude are both unavailable. It cannot read images; vision stays on
// the Gemini/Claude path.
const NOTRACK_API_KEY = (process.env.NOTRACK_API_KEY || "").trim();
const NOTRACK_MODEL = (process.env.NOTRACK_MODEL || "notrack-uncensored").trim();
const NOTRACK_BASE = (process.env.NOTRACK_BASE_URL || "https://api.notrack.ai/v1").trim();

const GEMINI_MODEL = (
  process.env.GEMINI_MODEL ||
  process.env.GEMINI_TEXT_MODEL ||
  // Leading with the currently-healthy model rather than the flagship — an
  // overloaded flagship 503s slowly and burns the caller's patience before
  // the first model that actually answers. Same reasoning as imageAnalysis.
  "gemini-3.6-flash"
).trim();

const GEMINI_MODELS = [
  ...new Set(
    GEMINI_MODEL.split(",")
      .map((m) => m.trim())
      .filter(Boolean)
      .concat([
        "gemini-3.6-flash",
        "gemini-3.8-flash",
        "gemini-3.5-flash",
        "gemini-3.5-flash-lite",
        "gemini-flash-lite-latest",
        "gemini-flash-latest"
      ])
  )
];

const ANTHROPIC_MODEL = (
  process.env.SUPPORT_AI_MODEL ||
  "claude-haiku-4-5-20251001"
).trim();

// Keys pasted out of a phone, a chat window or a formatted document pick up
// invisible characters: an ellipsis where the key was shortened, a curly quote,
// an en dash, a non-breaking space. HTTP headers only accept ASCII, so a single
// one kills the request with an error that explains nothing. Repair the
// cosmetic cases, then refuse anything still containing non-ASCII.
function cleanPastedKey(raw) {
  return String(raw || "")
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, "")   // zero-width / non-breaking
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")               // en/em dash
    .replace(/\u2026/g, "")                        // ellipsis
    .trim();
}

async function callNotrack({ system, messages, maxTokens, temperature, timeoutMs }) {
  // An ellipsis means the stored value is TRUNCATED, not prettified — stripping
  // it would produce a valid-looking but wrong key and a silent 401. Refuse it.
  if (/\u2026/.test(String(NOTRACK_API_KEY || ""))) {
    throw new Error("NoTrack key is truncated: the saved value contains an ellipsis instead of the rest of the key.");
  }
  const key = cleanPastedKey(NOTRACK_API_KEY);
  if (/[^\x20-\x7E]/.test(key)) {
    throw new Error("NoTrack key still contains a non-ASCII character after cleanup. Re-paste the full key.");
  }
  const body = JSON.stringify({
    model: NOTRACK_MODEL,
    messages: [
      ...(system ? [{ role: "system", content: system }] : []),
      ...messages.map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content }))
    ],
    max_tokens: maxTokens,
    temperature
  });

  const res = await fetch(`${NOTRACK_BASE.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json"
    },
    body,
    signal: AbortSignal.timeout(timeoutMs || 25000)
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const type = data?.error?.type || res.status;
    const err = new Error(`NoTrack ${type}: ${String(data?.error?.message || "").slice(0, 160)}`);
    err.status = res.status;
    throw err;
  }
  const text = data?.choices?.[0]?.message?.content || "";
  if (!String(text).trim()) throw new Error("NoTrack returned an empty reply.");
  return text;
}

function hasProvider() {
  return !!(OPENCODE_GO_API_KEY || GEMINI_API_KEY || ANTHROPIC_API_KEY || NOTRACK_API_KEY);
}

function normalizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((m) => m && typeof m.content === "string" && m.content.trim())
    .map((m) => ({ role: m.role === "assistant" || m.role === "model" ? "assistant" : "user", content: m.content }));
}

async function callGemini({ system, messages, maxTokens, temperature, timeoutMs }) {
  const contents = normalizeMessages(messages).map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }]
  }));
  const body = JSON.stringify({
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents,
    generationConfig: {
      temperature,
      maxOutputTokens: maxTokens
    }
  });

  let lastError = null;
  for (const model of GEMINI_MODELS) {
    const url =
      "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(model) +
      ":generateContent";
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "x-goog-api-key": GEMINI_API_KEY, "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (err) {
      lastError = err;
      continue;
    }
    const data = await res.json().catch(() => null);
    if (res.ok) {
      const parts = data?.candidates?.[0]?.content?.parts;
      const text = Array.isArray(parts) ? parts.map((p) => p?.text || "").join("").trim() : "";
      if (text) return text;
      lastError = new Error("Gemini returned an empty reply.");
      continue;
    }
    console.error("AI text error (gemini/" + model + "):", res.status, data?.error?.message || data);
    if (res.status === 404 || res.status === 429 || res.status === 503) {
      lastError = new Error("Gemini " + res.status);
      continue;
    }
    throw new Error(data?.error?.message || "Gemini error " + res.status);
  }
  throw lastError || new Error("No Gemini model answered.");
}

async function callOpenCodeGo({ system, messages, maxTokens, temperature, timeoutMs }) {
  const res = await fetch("https://opencode.ai/inference/go/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + OPENCODE_GO_API_KEY,
      "Content-Type": "application/json",
      "x-opencode-session": "vertex-ai-" + Date.now()
    },
    body: JSON.stringify({
      model: OPENCODE_GO_MODEL,
      messages: [
        ...(system ? [{ role: "system", content: system }] : []),
        ...normalizeMessages(messages)
      ],
      max_tokens: maxTokens,
      temperature
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message || "OpenCode Go error " + res.status);
  const text = data?.choices?.[0]?.message?.content || "";
  if (!text.trim()) throw new Error("OpenCode Go returned an empty reply.");
  return text.trim();
}

async function callAnthropic({ system, messages, maxTokens, temperature, timeoutMs }) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: ANTHROPIC_MODEL,
      max_tokens: maxTokens,
      temperature,
      ...(system ? { system } : {}),
      messages: normalizeMessages(messages).map((m) => ({ role: m.role, content: m.content }))
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.error?.message || "Anthropic error " + res.status);
  }
  const text = Array.isArray(data.content) ? data.content.map((b) => b.text || "").join("").trim() : "";
  if (!text) throw new Error("Anthropic returned an empty reply.");
  return text;
}

/**
 * Generate text from whichever provider is configured and willing.
 *
 * @param {object} opts
 * @param {string} [opts.system]      system instructions
 * @param {Array}  opts.messages      [{role:'user'|'assistant', content}]
 * @param {string} [opts.prompt]      shorthand for a single user message
 * @param {number} [opts.maxTokens]
 * @param {number} [opts.temperature]
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<{text: string, provider: 'gemini'|'anthropic'}>}
 */
async function generateText(opts = {}) {
  const messages = opts.messages || (opts.prompt ? [{ role: "user", content: opts.prompt }] : []);
  if (!messages.length) throw new Error("generateText needs at least one message.");
  const settings = {
    system: opts.system || "",
    messages,
    maxTokens: opts.maxTokens || 400,
    temperature: typeof opts.temperature === "number" ? opts.temperature : 0.4,
    timeoutMs: opts.timeoutMs || 25000
  };

  const attempts = [];
  if (OPENCODE_GO_API_KEY) {
    try {
      return { text: await callOpenCodeGo(settings), provider: "opencode-go" };
    } catch (err) {
      attempts.push("opencode-go: " + err.message);
    }
  }
  if (GEMINI_API_KEY) {
    try {
      return { text: await callGemini(settings), provider: "gemini" };
    } catch (err) {
      attempts.push("gemini: " + err.message);
    }
  }
  if (ANTHROPIC_API_KEY) {
    try {
      return { text: await callAnthropic(settings), provider: "anthropic" };
    } catch (err) {
      attempts.push("anthropic: " + err.message);
    }
  }
  if (NOTRACK_API_KEY) {
    try {
      return { text: await callNotrack(settings), provider: "notrack" };
    } catch (err) {
      attempts.push("notrack: " + err.message);
    }
  }
  throw new Error(
    attempts.length
      ? "No AI provider answered (" + attempts.join(" | ") + ")"
      : "No AI provider is configured."
  );
}

module.exports = { generateText, hasProvider, GEMINI_MODELS };
