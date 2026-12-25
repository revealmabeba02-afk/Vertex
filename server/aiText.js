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

// Groq — 003 "Warden". Free tier, OpenAI-compatible, and fast enough that the
// fallback is invisible: when Gemini's free tier 503s or hangs, Warden answers
// in about a second instead of making a customer wait for a paid key. It sits
// before Anthropic and NoTrack because those cost money per token.
const GROQ_API_KEY = (process.env.GROQ_API_KEY || "").trim();
const GROQ_MODEL = (process.env.GROQ_MODEL || "openai/gpt-oss-120b").trim();
const GROQ_BASE = (process.env.GROQ_BASE_URL || "https://api.groq.com/openai/v1").trim();

// Q4 - the free-AI swarm. Fifteen free-tier providers behind one interface.
// It sits after every main-chain provider: when Gemini, Groq, Claude and
// NoTrack are all dry, Q4 walks the swarm and takes the first free model
// that answers. Pure insurance; costs nothing when the main chain works.
const q4 = require("./q4");

// A healthy Gemini answers in 1-3s. A struggling one hangs until the timeout,
// and with six candidate models that used to mean a minute of silence before
// the next provider was even tried. Cap the whole Gemini attempt: three models,
// seven seconds each, fourteen seconds total — then Warden takes it.
const GEMINI_ATTEMPT_MS = 7000;
const GEMINI_BUDGET_MS = 14000;

const { logAgentEvent } = require("./agentEvents");

// Warden's takeover is worth one line on /brain, not one per request. When
// Gemini is down the engine can call Groq hundreds of times a day; unfiltered,
// the feed would become a wall of "003 answered" and bury 001 and 002. One
// entry per ten minutes keeps the signal and still proves the backup is live.
let wardenLoggedAt = 0;
function noteWarden(ok, attempts, err, ms) {
  const now = Date.now();
  if (now - wardenLoggedAt < 10 * 60 * 1000) return;
  wardenLoggedAt = now;
  const earlier = attempts.filter((a) => !a.startsWith("groq:"));
  const why = earlier.length ? earlier[earlier.length - 1] : "no earlier provider configured";
  if (ok) {
    const fromGemini = /gemini/i.test(why);
    const detail = /429/.test(why)
      ? "quota 429"
      : /cooldown/i.test(why)
      ? "still in quota cooldown"
      : why;
    logAgentEvent("003", true, `Took over${fromGemini ? " from Gemini" : ""} — ${detail}. Answering on Groq.`, ms);
  } else {
    logAgentEvent("003", false, "Could not answer: " + String(err?.message || why).slice(0, 180), ms);
  }
}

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

async function callGroq({ system, messages, maxTokens, temperature, timeoutMs }) {
  // Same pasted-key repair as NoTrack: a phone keyboard or a chat window can
  // leave an ellipsis or a curly quote, and a header carrying that is rejected
  // with an error that never mentions the key.
  if (/\u2026/.test(String(GROQ_API_KEY || ""))) {
    throw new Error("Groq key is truncated: the saved value contains an ellipsis instead of the rest of the key.");
  }
  const key = cleanPastedKey(GROQ_API_KEY);
  if (/[^\x20-\x7E]/.test(key)) {
    throw new Error("Groq key still contains a non-ASCII character after cleanup. Re-paste the full key.");
  }

  const isReasoning = /gpt-oss/i.test(GROQ_MODEL);
  const payload = {
    model: GROQ_MODEL,
    messages: [
      ...(system ? [{ role: "system", content: system }] : []),
      ...normalizeMessages(messages)
    ],
    // GPT-OSS thinks before it writes, and those thinking tokens come out of
    // the same budget. A caller asking for 16 tokens gets HTTP 200 with an
    // empty content field — the model spent all 16 thinking. Floor the budget
    // for reasoning models so a short answer still has room to be written.
    max_completion_tokens: Math.max(isReasoning ? 320 : 64, Number(maxTokens) || 400)
  };
  if (isReasoning) {
    // "low" keeps a support answer quick. Without it the model can spend the
    // whole token budget thinking and return an empty content field.
    payload.reasoning_effort = "low";
  } else {
    payload.temperature = temperature;
  }

  const res = await fetch(`${GROQ_BASE.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs || 20000)
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const message = data?.error?.message || "Groq error " + res.status;
    const err = new Error("Groq " + res.status + ": " + String(message).slice(0, 160));
    err.status = res.status;
    throw err;
  }
  const text = data?.choices?.[0]?.message?.content || "";
  if (!String(text).trim()) throw new Error("Groq returned an empty reply.");
  return String(text).trim();
}

function hasProvider() {
  const modelProvider = require("./modelProvider");
  return !!(OPENCODE_GO_API_KEY || GEMINI_API_KEY || GROQ_API_KEY || ANTHROPIC_API_KEY || NOTRACK_API_KEY || modelProvider.hasOllama() || q4.readyCount());
}

// Booleans only — never the key. Used by /brain and /api/admin/truth so the
// owner can see which hunters have a working key without exposing one.
function providerStatus() {
  return {
    gemini: Boolean(GEMINI_API_KEY),
    groq: Boolean(GROQ_API_KEY),
    anthropic: Boolean(ANTHROPIC_API_KEY),
    ollama: require("./modelProvider").hasOllama(),
    notrack: Boolean(NOTRACK_API_KEY),
    opencodeGo: Boolean(OPENCODE_GO_API_KEY)
  };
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
  const deadline = Date.now() + Math.min(timeoutMs || GEMINI_BUDGET_MS, GEMINI_BUDGET_MS);
  let tried = 0;
  for (const model of GEMINI_MODELS) {
    // A 429 means THIS model's bucket is empty for the day, not the whole
    // provider: flash-lite has its own quota and keeps answering after the
    // flagships are exhausted. Skip known-dead models without a request.
    if ((geminiModelQuotaUntil[model] || 0) > Date.now()) continue;
    if (tried >= 3) break;
    if (Date.now() >= deadline) {
      lastError = new Error("Gemini ran out of time before a model answered.");
      break;
    }
    tried += 1;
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
        signal: AbortSignal.timeout(Math.min(timeoutMs || GEMINI_ATTEMPT_MS, GEMINI_ATTEMPT_MS))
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
    if (res.status === 429) {
      // Fast rejection (about a second) — remember the model for the cooldown
      // window and DON'T count it against the 3-attempt cap. The cap exists to
      // stop slow hangs from eating the 14s budget; counting quota misses is
      // what used to stop the walk before the lite models were ever reached.
      geminiModelQuotaUntil[model] = Date.now() + GEMINI_QUOTA_COOLDOWN_MS;
      tried -= 1;
      const e = new Error("Gemini 429");
      e.status = 429;
      lastError = e;
      continue;
    }
    if (res.status === 404 || res.status === 503) {
      const e = new Error("Gemini " + res.status);
      e.status = res.status;
      lastError = e;
      continue;
    }
    const failure = new Error(data?.error?.message || "Gemini error " + res.status);
    failure.status = res.status;
    throw failure;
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

// ---- Provider usage --------------------------------------------------------
// Counts per process, reset on deploy. Not a replacement for Google's quota
// dashboard — it is the answer to "is Gemini still being hammered, and how
// often is it returning 429?" without leaving the page.
const PROVIDER_USAGE = {
  opencodeGo: { attempts: 0, ok: 0, fail: 0, statuses: {} },
  groq: { attempts: 0, ok: 0, fail: 0, statuses: {} },
  gemini: { attempts: 0, ok: 0, fail: 0, statuses: {} },
  anthropic: { attempts: 0, ok: 0, fail: 0, statuses: {} },
  ollama: { attempts: 0, ok: 0, fail: 0, statuses: {} },
  notrack: { attempts: 0, ok: 0, fail: 0, statuses: {} }
};

function trackProvider(name, ok, err) {
  const u = PROVIDER_USAGE[name];
  if (!u) return;
  u.attempts += 1;
  if (ok) {
    u.ok += 1;
  } else {
    u.fail += 1;
    const fromMessage = Number((/(\d{3})/.exec(String(err && err.message ? err.message : "")) || [])[1]) || 0;
    const code = (err && err.status) || fromMessage;
    if (code) u.statuses[code] = (u.statuses[code] || 0) + 1;
  }
  u.lastAt = new Date().toISOString();
}

function providerUsage() {
  return JSON.parse(JSON.stringify(PROVIDER_USAGE));
}

// What 001 needs to answer honestly: which provider last carried the work and
// whether Gemini is in quota cooldown. Without this it sees 429 log lines and
// concludes the product is degraded, then suggests a fallback that already
// exists.
let lastGoodProvider = null;

function providerRuntime() {
  const cooling = geminiBlockedUntil > Date.now();
  return {
    lastGoodProvider,
    geminiCooldown: cooling
      ? {
          active: true,
          until: new Date(geminiBlockedUntil).toISOString(),
          secondsLeft: Math.max(0, Math.round((geminiBlockedUntil - Date.now()) / 1000))
        }
      : { active: false },
    chain: ["gemini", "groq (003 Warden)", "anthropic", "notrack"],
    note:
      "A Gemini 429 is expected on the free tier. It is not an outage while a later provider answers."
  };
}

// ---- Gemini quota cooldown ------------------------------------------------
// A 429 from the free tier means the day's quota is gone, not that the next
// call will work. Without this, every answer wasted a request on a provider
// that could not answer, then fell through — slow and noisy. After a 429
// Gemini is skipped for 30 minutes; after a 503 or a timeout, for 2 minutes.
const GEMINI_QUOTA_COOLDOWN_MS = 30 * 60 * 1000;
const GEMINI_ERROR_COOLDOWN_MS = 2 * 60 * 1000;
let geminiBlockedUntil = 0;
// Per-MODEL quota memory (model -> epoch ms): the flagships and the lite
// models have separate free-tier buckets, so a 429 on one must not mark the
// whole provider dead while another model still answers.
const geminiModelQuotaUntil = Object.create(null);

function geminiCoolingDown() {
  return Date.now() < geminiBlockedUntil;
}

function errorStatus(err) {
  const direct = Number(err && err.status);
  if (direct) return direct;
  const m = /(\d{3})/.exec(String(err && err.message ? err.message : ""));
  return m ? Number(m[1]) : 0;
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
      const text = await callOpenCodeGo(settings);
      trackProvider("opencodeGo", true);
      lastGoodProvider = "opencode-go";
      return { text, provider: "opencode-go" };
    } catch (err) {
      trackProvider("opencodeGo", false, err);
      attempts.push("opencode-go: " + err.message);
    }
  }
  // Gemini first while it has quota. After a 429 it is put in a cooldown and
  // skipped entirely, so a day of exhausted free-tier quota costs one failed
  // request, not one per answer. When the quota resets, Gemini is tried again
  // and the free provider comes back automatically.
  if (GEMINI_API_KEY) {
    if (geminiCoolingDown()) {
      attempts.push("gemini: quota cooldown");
    } else {
      try {
        const text = await callGemini(settings);
        geminiBlockedUntil = 0;
        trackProvider("gemini", true);
        lastGoodProvider = "gemini";
        return { text, provider: "gemini" };
      } catch (err) {
        trackProvider("gemini", false, err);
        const status = errorStatus(err);
        if (status === 429) geminiBlockedUntil = Date.now() + GEMINI_QUOTA_COOLDOWN_MS;
        else if (status === 503 || !status) geminiBlockedUntil = Date.now() + GEMINI_ERROR_COOLDOWN_MS;
        attempts.push("gemini: " + err.message);
      }
    }
  }
  if (GROQ_API_KEY) {
    const started = Date.now();
    try {
      const text = await callGroq(settings);
      trackProvider("groq", true);
      lastGoodProvider = "groq";
      noteWarden(true, attempts, null, Date.now() - started);
      return { text, provider: "groq" };
    } catch (err) {
      trackProvider("groq", false, err);
      attempts.push("groq: " + err.message);
      noteWarden(false, attempts, err, Date.now() - started);
    }
  }
  if (ANTHROPIC_API_KEY) {
    try {
      const text = await callAnthropic(settings);
      trackProvider("anthropic", true);
      lastGoodProvider = "anthropic";
      return { text, provider: "anthropic" };
    } catch (err) {
      trackProvider("anthropic", false, err);
      attempts.push("anthropic: " + err.message);
    }
  }
  // Ollama — local free AI (Qwen3). Only tried if OLLAMA_ENABLED=true.
  // Sits before NoTrack so a local model is preferred over the remote swarm.
  const modelProvider = require("./modelProvider");
  if (modelProvider.hasOllama()) {
    try {
      const text = await modelProvider.callOllama(settings);
      trackProvider("ollama", true);
      lastGoodProvider = "ollama";
      return { text, provider: "ollama" };
    } catch (err) {
      trackProvider("ollama", false, err);
      attempts.push("ollama: " + err.message);
    }
  }
  if (NOTRACK_API_KEY) {
    try {
      const text = await callNotrack(settings);
      trackProvider("notrack", true);
      lastGoodProvider = "notrack";
      return { text, provider: "notrack" };
    } catch (err) {
      trackProvider("notrack", false, err);
      attempts.push("notrack: " + err.message);
    }
  }
  // Q4 - the free-AI swarm - catches everything the main chain could not.
  // The main chain's providers are skipped here: they just failed, and
  // re-asking them would only add twenty seconds before the same answer.
  try {
    const out = await q4.ask({
      system: settings.system,
      messages: settings.messages,
      maxTokens: settings.maxTokens,
      temperature: settings.temperature,
      timeoutMs: 18000,
      skip: ["gemini", "groq", "anthropic", "notrack", "opencode-go"]
    });
    trackProvider("q4", true);
    lastGoodProvider = "q4-" + out.provider;
    return { text: out.text, provider: "q4-" + out.provider };
  } catch (err) {
    trackProvider("q4", false, err);
    attempts.push("q4: " + err.message);
  }

  throw new Error(
    attempts.length
      ? "No AI provider answered (" + attempts.join(" | ") + ")"
      : "No AI provider is configured."
  );
}

module.exports = { generateText, hasProvider, providerStatus, providerUsage, providerRuntime, GEMINI_MODELS };
