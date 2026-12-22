// Q4 — the free-AI swarm.
//
// Fifteen free-tier providers behind one OpenAI-compatible interface. The main
// text chain (OpenCode Go → Gemini → Groq → Claude → Notrack) and the vision
// race still answer first; Q4 is the net underneath — when they are dry,
// overloaded or out of credit (Claude hitting $0 mid-scan is what spawned
// this), Q4 walks the swarm and takes the first free model that answers.
//
// Nothing here ever shows a key: status() returns booleans, names and env var
// names only, so the admin panel can tell the owner exactly which free key is
// still missing without exposing one.

const PROVIDERS = [
  {
    id: "gemini",
    name: "Google Gemini",
    env: "GEMINI_API_KEY",
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    // The lite model has its own free-tier quota bucket: on a quota day the
    // flagships (3.6/3.8/3.5) are all 429 while flash-lite still answers.
    model: "gemini-flash-lite-latest",
    visionModel: "gemini-flash-lite-latest",
    docs: "https://aistudio.google.com/apikey",
    core: true
  },
  {
    // Keyless and always ready: Pollinations' Classic API answers anonymous
    // callers (1 reply / 45s per network) with no signup and no env var.
    // Text only (their free tier has vision: false) — this is the provider
    // that keeps chat alive when every key is dry, out of credit or over
    // quota. Tries the OpenAI-compatible POST first, falls back to the plain
    // GET endpoint when their model alias is unhealthy.
    id: "pollinations",
    name: "Pollinations (no key needed)",
    env: null,
    keyless: true,
    url: "https://text.pollinations.ai/openai",
    model: "openai-fast",
    docs: "https://text.pollinations.ai",
    core: true
  },
  {
    id: "groq",
    name: "Groq",
    env: "GROQ_API_KEY",
    url: "https://api.groq.com/openai/v1/chat/completions",
    model: "llama-3.3-70b-versatile",
    visionModel: "meta-llama/llama-4-scout-17b-16e-instruct",
    docs: "https://console.groq.com/keys",
    core: true
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    env: "OPENROUTER_API_KEY",
    url: "https://openrouter.ai/api/v1/chat/completions",
    model: "meta-llama/llama-3.3-70b-instruct:free",
    visionModel: "google/gemini-2.0-flash-exp:free",
    docs: "https://openrouter.ai/keys"
  },
  {
    id: "cerebras",
    name: "Cerebras",
    env: "CEREBRAS_API_KEY",
    url: "https://api.cerebras.ai/v1/chat/completions",
    model: "llama3.3-70b",
    docs: "https://cloud.cerebras.ai/"
  },
  {
    id: "mistral",
    name: "Mistral",
    env: "MISTRAL_API_KEY",
    url: "https://api.mistral.ai/v1/chat/completions",
    model: "mistral-small-latest",
    visionModel: "pixtral-12b-2409",
    docs: "https://console.mistral.ai/api-keys"
  },
  {
    id: "github",
    name: "GitHub Models",
    env: "GITHUB_MODELS_TOKEN",
    url: "https://models.github.ai/inference/chat/completions",
    model: "openai/gpt-4o-mini",
    visionModel: "openai/gpt-4o-mini",
    docs: "https://github.com/marketplace/models"
  },
  {
    id: "sambanova",
    name: "SambaNova",
    env: "SAMBANOVA_API_KEY",
    url: "https://api.sambanova.ai/v1/chat/completions",
    model: "Meta-Llama-3.3-70B-Instruct",
    docs: "https://cloud.sambanova.ai/apis"
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM",
    env: "NVIDIA_API_KEY",
    url: "https://integrate.api.nvidia.com/v1/chat/completions",
    model: "meta/llama-3.3-70b-instruct",
    docs: "https://build.nvidia.com/"
  },
  {
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    env: "CLOUDFLARE_API_TOKEN",
    accountEnv: "CLOUDFLARE_ACCOUNT_ID",
    url: "https://api.cloudflare.com/client/v4/accounts/__ACCOUNT__/ai/openai/v1/chat/completions",
    model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    docs: "https://dash.cloudflare.com/"
  },
  {
    id: "huggingface",
    name: "HuggingFace",
    env: "HF_TOKEN",
    url: "https://router.huggingface.co/v1/chat/completions",
    model: "meta-llama/Llama-3.3-70B-Instruct",
    docs: "https://huggingface.co/settings/tokens"
  },
  {
    id: "zhipu",
    name: "Zhipu GLM (free)",
    env: "ZHIPU_API_KEY",
    url: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
    model: "glm-4-flash",
    docs: "https://open.bigmodel.cn/usercenter/apikeys"
  },
  {
    id: "dashscope",
    name: "Alibaba Qwen",
    env: "DASHSCOPE_API_KEY",
    url: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
    model: "qwen-plus",
    visionModel: "qwen-vl-plus",
    docs: "https://dashscope.console.aliyun.com/api-keys"
  },
  {
    id: "moonshot",
    name: "Moonshot Kimi",
    env: "MOONSHOT_API_KEY",
    url: "https://api.moonshot.cn/v1/chat/completions",
    model: "moonshot-v1-8k",
    docs: "https://platform.moonshot.cn/console/api-keys"
  },
  {
    id: "together",
    name: "Together AI",
    env: "TOGETHER_API_KEY",
    url: "https://api.together.xyz/v1/chat/completions",
    model: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    docs: "https://api.together.ai/settings/api-keys"
  },
  {
    id: "perplexity",
    name: "Perplexity",
    env: "PERPLEXITY_API_KEY",
    url: "https://api.perplexity.ai/chat/completions",
    model: "sonar",
    docs: "https://www.perplexity.ai/settings/api"
  }
];

// Last probe per provider — filled by chatOnce()/testAll() so the admin card
// can show "answered in 840ms" or the short error. Never holds the key.
const lastProbe = Object.create(null);

function keyOf(p) {
  if (p.keyless) return "keyless"; // no secret exists for this provider
  const key = String(process.env[p.env] || "").trim();
  if (!key) return "";
  if (p.accountEnv && !String(process.env[p.accountEnv] || "").trim()) return "";
  return key;
}

function isReady(p) {
  return Boolean(keyOf(p));
}

function readyCount() {
  return PROVIDERS.filter(isReady).length;
}

// Booleans, names, env var names — never the key itself.
function status() {
  return PROVIDERS.map((p) => ({
    id: p.id,
    name: p.name,
    env: p.env,
    keyless: Boolean(p.keyless),
    accountEnv: p.accountEnv || null,
    model: p.model,
    vision: Boolean(p.visionModel),
    docs: p.docs,
    core: Boolean(p.core),
    ready: isReady(p),
    last: lastProbe[p.id] || null
  }));
}

function resolveUrl(p) {
  if (!p.accountEnv) return p.url;
  return p.url.replace("__ACCOUNT__", encodeURIComponent(String(process.env[p.accountEnv] || "").trim()));
}

function extractContent(data) {
  const message = data && data.choices && data.choices[0] && data.choices[0].message;
  if (!message) return "";
  const content = message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === "string" ? part : (part && part.text) || "")).join("");
  }
  return "";
}

// Pollinations Classic: keyless, one free reply every 45 seconds per network.
// POST first (keeps the system prompt and multi-turn intact), plain GET as
// fallback. Their single free model routes through one upstream alias that
// has been intermittently broken (400 "invalid model or alias") — when their
// side is healthy both doors answer, when it is not the caller moves on to
// the next provider. The GET prompt must fit in a URL, so a long conversation
// is trimmed head+tail; the question sits at the end, so the tail survives.
async function pollinationsChat({ chatMessages, maxTokens, temperature, timeoutMs, note }) {
  try {
    const res = await fetch("https://text.pollinations.ai/openai", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "VertexChartScanner/1.0" },
      body: JSON.stringify({
        model: "openai-fast",
        messages: chatMessages,
        max_tokens: maxTokens,
        temperature
      }),
      signal: AbortSignal.timeout(Math.min(timeoutMs, 15000))
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      const text = extractContent(data);
      if (text.trim()) {
        note(true);
        return text;
      }
    }
  } catch (err) {
    // fall through to the GET door
  }

  const full = chatMessages
    .map((m) => (m.role === "assistant" ? "Assistant: " : m.role === "system" ? "System: " : "") + m.content)
    .join("\n\n");
  const prompt = full.length > 3000 ? full.slice(0, 1500) + "\n...\n" + full.slice(-1400) : full;
  let res;
  try {
    res = await fetch("https://text.pollinations.ai/" + encodeURIComponent(prompt), {
      headers: { "User-Agent": "VertexChartScanner/1.0" },
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    const msg = err && err.name === "TimeoutError" ? "timed out" : (err && err.message) || "unreachable";
    note(false, msg);
    throw new Error("pollinations: " + msg);
  }
  const text = await res.text().catch(() => "");
  if (!res.ok) {
    note(false, "HTTP " + res.status);
    throw new Error("pollinations HTTP " + res.status + " " + String(text).slice(0, 120));
  }
  if (!String(text).trim()) {
    note(false, "empty reply");
    throw new Error("pollinations returned an empty reply");
  }
  note(true);
  return String(text);
}

// One provider, one shot. Records the probe result for the admin card.
async function chatOnce(p, { system, messages, maxTokens = 400, temperature = 0.4, timeoutMs = 18000, vision = false, imageParts = null }) {
  const key = keyOf(p);
  if (!key) throw new Error(p.id + ": no key set");

  const chatMessages = [];
  if (system) chatMessages.push({ role: "system", content: system });
  for (const m of messages || []) {
    if (m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim()) {
      chatMessages.push({ role: m.role, content: m.content });
    }
  }
  if (imageParts) {
    // Vision shape: the last user message becomes [text, image_url, …].
    const lastUser = [...chatMessages].reverse().find((m) => m.role === "user");
    if (lastUser) {
      lastUser.content = [
        { type: "text", text: lastUser.content },
        ...imageParts
      ];
    }
  }

  const body = JSON.stringify({
    model: vision && p.visionModel ? p.visionModel : p.model,
    messages: chatMessages,
    max_tokens: maxTokens,
    temperature
  });

  const headers = {
    "Content-Type": "application/json",
    "User-Agent": "VertexChartScanner/1.0"
  };
  // Keyless providers get no Authorization header at all — a fabricated
  // "Bearer keyless" would just be rejected by some endpoints.
  if (!p.keyless) headers.Authorization = "Bearer " + key;
  if (p.id === "openrouter") {
    headers["HTTP-Referer"] = "https://vertex-9s4c.onrender.com";
    headers["X-Title"] = "Vertex Chart Scanner";
  }

  const started = Date.now();
  const note = (ok, error) => {
    lastProbe[p.id] = ok
      ? { ok: true, ms: Date.now() - started, at: Date.now() }
      : { ok: false, error: String(error || "").slice(0, 160), at: Date.now() };
  };

  // Pollinations has no key and two doors: the OpenAI-compatible POST (when
  // their Classic model alias is healthy) and a plain GET that always answers
  // anonymous callers. Try POST first, fall back to GET on any failure.
  if (p.keyless && p.id === "pollinations") {
    return pollinationsChat({ chatMessages, maxTokens, temperature, timeoutMs, note });
  }

  let response;
  try {
    response = await fetch(resolveUrl(p), {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    const msg = err && err.name === "TimeoutError" ? "timed out" : (err && err.message) || "unreachable";
    note(false, msg);
    throw new Error(p.id + ": " + msg);
  }

  let raw = "";
  try {
    raw = await response.text();
  } catch (err) {
    note(false, "read failed");
    throw new Error(p.id + ": response unreadable");
  }
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch (err) {
    /* non-JSON body handled below */
  }

  if (!response.ok) {
    const detail =
      (data && data.error && (data.error.message || data.error.type)) ||
      (data && data.message) ||
      raw.slice(0, 120);
    note(false, "HTTP " + response.status);
    throw new Error(p.id + " HTTP " + response.status + " " + String(detail).slice(0, 120));
  }

  const text = extractContent(data);
  if (!text.trim()) {
    note(false, "empty reply");
    throw new Error(p.id + " returned an empty reply");
  }
  note(true);
  return text;
}

// Walk the swarm in registry order, first answer wins. `skip` lists ids the
// caller already tried (the main chain owns gemini/groq/anthropic — Q4 must
// not burn twenty more seconds re-asking a provider that just failed).
async function ask({ system, messages, maxTokens, temperature, timeoutMs = 18000, skip = [] }) {
  const skipSet = new Set(skip);
  const list = PROVIDERS.filter((p) => isReady(p) && !skipSet.has(p.id));
  if (!list.length) throw new Error("no free Q4 keys set yet");

  const errors = [];
  for (const p of list) {
    try {
      const text = await chatOnce(p, { system, messages, maxTokens, temperature, timeoutMs });
      return { text, provider: p.id };
    } catch (err) {
      errors.push(err.message);
    }
  }
  throw new Error(errors.join(" | ") || "no Q4 provider answered");
}

// Last-resort vision for chart scans: the same compact JSON prompt the main
// race uses, sent to whichever free vision models have keys. The caller
// parses the JSON exactly like it does for every other provider.
async function askVision({ buffer, mimeType, system, userText, skip = [], timeoutMs = 22000, maxProviders = 4 }) {
  const skipSet = new Set(skip);
  const list = PROVIDERS.filter((p) => isReady(p) && p.visionModel && !skipSet.has(p.id)).slice(0, maxProviders);
  if (!list.length) throw new Error("no free Q4 vision keys set yet");

  const imageParts = [
    {
      type: "image_url",
      image_url: { url: `data:${mimeType || "image/png"};base64,${buffer.toString("base64")}` }
    }
  ];

  const errors = [];
  for (const p of list) {
    try {
      const text = await chatOnce(p, {
        system,
        messages: [{ role: "user", content: userText }],
        maxTokens: 900,
        temperature: 0.2,
        timeoutMs,
        vision: true,
        imageParts
      });
      return text;
    } catch (err) {
      errors.push(err.message);
    }
  }
  throw new Error(errors.join(" | ") || "no Q4 vision provider answered");
}

// Probe every configured provider in parallel with a tiny prompt. Unset keys
// are skipped without a call. Results land in status()[i].last.
async function testAll() {
  const configured = PROVIDERS.filter(isReady);
  await Promise.allSettled(
    configured.map((p) =>
      chatOnce(p, {
        messages: [{ role: "user", content: "Reply with exactly: Q4 OK" }],
        maxTokens: 8,
        temperature: 0,
        timeoutMs: 12000
      })
    )
  );
  return status();
}

module.exports = { PROVIDERS, status, readyCount, ask, askVision, testAll, isReady };
