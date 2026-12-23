// Vertex notifications — one call, whichever pipe is configured.
//
// The agents need a way to reach King without him opening the dashboard. Four
// pipes, in order of how easy they are to turn on:
//
//   • Email    — already live (Resend). Works today, zero new accounts.
//   • ntfy     — no account at all: pick a topic name, subscribe in a browser
//                or the ntfy app, done. Best option when there is no phone.
//   • Discord  — one webhook URL from a server's channel settings.
//   • Telegram — needs a bot token from @BotFather, which needs a Telegram
//                account, which needs a phone number to register.
//   • WhatsApp — Meta Cloud API (official). Needs a token, a phone number id
//                and the owner's number; an approved template is required
//                outside the 24-hour reply window.
//
// Nothing here decides *what* to say. It takes text and delivers it. That
// separation is deliberate: the agents can be wrong, and a delivery layer that
// only carries messages can't make things worse.
//
// Every message is redacted before it leaves: API keys, bearer tokens, PINs
// and anything that looks like a secret are stripped, because a chat channel is
// less private than the server that sent it.

const TELEGRAM_MAX = 4000;
const DISCORD_MAX = 1900;
const NTFY_MAX = 3900;

function env(name) {
  return (process.env[name] || "").trim();
}

function channels() {
  const list = [];
  if (env("TELEGRAM_BOT_TOKEN") && env("TELEGRAM_CHAT_ID")) list.push("telegram");
  if (env("DISCORD_WEBHOOK_URL")) list.push("discord");
  if (env("NTFY_TOPIC")) list.push("ntfy");
  if (env("RESEND_API_KEY")) list.push("email");
  if (env("WHATSAPP_TOKEN") && env("WHATSAPP_PHONE_NUMBER_ID") && env("WHATSAPP_TO")) list.push("whatsapp");
  return list;
}

// Secrets that must never appear in a chat log, a screenshot, or a notification
// history. Patterns are deliberately broad — a false redaction costs nothing,
// a leaked key costs the account.
const SECRET_PATTERNS = [
  /\b(sk|pk|rk|rnd|re|whsec|xox[baprs])[-_][A-Za-z0-9_-]{12,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b[A-Za-z0-9_-]{40,}\b/g,
  /\b(pass(word)?|pin|token|secret|api[_-]?key)\s*[:=]\s*\S+/gi
];

function redact(text) {
  let out = String(text == null ? "" : text);
  for (const re of SECRET_PATTERNS) out = out.replace(re, "[redacted]");
  return out;
}

function clamp(text, max) {
  const s = String(text || "").trim();
  if (s.length <= max) return s;
  return s.slice(0, max - 20) + "\n… (truncated)";
}

async function post(url, body, headers = {}, timeoutMs = 12000) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await res.text().catch(() => "");
  return { ok: res.ok, status: res.status, body: text.slice(0, 300) };
}

async function sendTelegram(text, title) {
  const token = env("TELEGRAM_BOT_TOKEN");
  const chatId = env("TELEGRAM_CHAT_ID");
  const message = clamp(title ? `${title}\n\n${text}` : text, TELEGRAM_MAX);
  const r = await post(`https://api.telegram.org/bot${token}/sendMessage`, {
    chat_id: chatId,
    text: message,
    disable_web_page_preview: true
  });
  if (r.ok) return r;
  throw new Error(`Telegram ${r.status}: ${r.body}`);
}

async function sendDiscord(text, title) {
  const url = env("DISCORD_WEBHOOK_URL");
  const content = clamp(title ? `**${title}**\n${text}` : text, DISCORD_MAX);
  const r = await post(url, { content, allowed_mentions: { parse: [] } });
  if (r.ok) return r;
  throw new Error(`Discord ${r.status}: ${r.body}`);
}

async function sendNtfy(text, title) {
  const base = env("NTFY_URL") || "https://ntfy.sh";
  const topic = env("NTFY_TOPIC");
  const token = env("NTFY_TOKEN");
  const headers = {
    "Content-Type": "text/plain; charset=utf-8",
    Title: (title || "001").slice(0, 120),
    Tags: "robot"
  };
  // The token is not needed while the topic is open, but sending authenticated
  // from day one means locking the topic later does not silently break delivery.
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(`${base.replace(/\/+$/, "")}/${encodeURIComponent(topic)}`, {
    method: "POST",
    headers,
    body: clamp(text, NTFY_MAX),
    signal: AbortSignal.timeout(12000)
  });
  const body = await res2text(r);
  if (r.ok) return { ok: true, status: r.status, body };
  throw new Error(`ntfy ${r.status}: ${body}`);
}

async function res2text(r) {
  return (await r.text().catch(() => "")).slice(0, 300);
}

async function sendWhatsApp(text, title) {
  const token = env("WHATSAPP_TOKEN");
  const phoneNumberId = env("WHATSAPP_PHONE_NUMBER_ID");
  const to = env("WHATSAPP_TO");
  const version = env("WHATSAPP_API_VERSION") || "v20.0";
  const message = clamp(title ? `${title}\n\n${text}` : text, 3900);
  const template = env("WHATSAPP_TEMPLATE_NAME");
  const lang = env("WHATSAPP_TEMPLATE_LANG") || "en_US";
  // Outside the 24-hour reply window Meta only accepts template messages, so
  // when a pre-approved template with one body variable is configured it is
  // used instead of plain text.
  const body = template
    ? {
        messaging_product: "whatsapp",
        to,
        type: "template",
        template: {
          name: template,
          language: { code: lang },
          components: [{ type: "body", parameters: [{ type: "text", text: message }] }]
        }
      }
    : {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "text",
        text: { preview_url: false, body: message }
      };
  const r = await post(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, body, {
    Authorization: `Bearer ${token}`
  });
  if (r.ok) return r;
  throw new Error(`WhatsApp ${r.status}: ${r.body}`);
}

async function sendEmail(text, title) {
  const apiKey = env("RESEND_API_KEY");
  // onboarding@resend.dev is the only sender this account can use until a
  // domain is verified, and with it Resend only delivers to the address the
  // account itself is registered under. So the owner's own inbox is the
  // default target — an alert that bounces is worse than no alert, because it
  // looks like the system is working.
  // The owner wants 001's messages in more than one inbox. ALERT_EMAIL may be a
  // comma-separated list. One catch that is not ours to fix: while the sender
  // is Resend's sandbox address (onboarding@resend.dev), Resend only delivers
  // to the address the Resend account is registered under — every other
  // recipient is rejected and the whole send fails. So extra recipients are
  // only added once a verified sending domain is configured.
  const from = env("LINK_ALERT_FROM") || "Vertex <onboarding@resend.dev>";
  const configured = String(env("ALERT_EMAIL") || env("ADMIN_EMAIL") || "revealmabeba02@gmail.com")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const sandboxSender = /onboarding@resend\.dev/i.test(from);
  const recipients = Array.from(new Set(sandboxSender ? configured.slice(0, 1) : configured.concat(["revealmabeba@icloud.com"])));
  const to = recipients[0];
  const r = await post(
    "https://api.resend.com/emails",
    {
      from,
      to: recipients,
      subject: (title || "001").slice(0, 120),
      text
    },
    { Authorization: `Bearer ${apiKey}` }
  );
  if (r.ok) return r;
  throw new Error(`Email ${r.status}: ${r.body}`);
}

const SENDERS = {
  telegram: sendTelegram,
  discord: sendDiscord,
  ntfy: sendNtfy,
  email: sendEmail,
  whatsapp: sendWhatsApp
};

// Deliver to every configured pipe. One broken pipe must not stop the others —
// if Telegram's API is down, the email still goes.
async function notify({ title = "001", text = "", only = null } = {}) {
  const configured = channels().filter((c) => !only || only.includes(c));
  const body = redact(text);
  const safeTitle = redact(title);

  if (!configured.length) {
    return {
      delivered: [],
      failed: [],
      skipped: "No channel is configured. Set TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID, DISCORD_WEBHOOK_URL, NTFY_TOPIC, RESEND_API_KEY, or WHATSAPP_TOKEN + WHATSAPP_PHONE_NUMBER_ID + WHATSAPP_TO."
    };
  }

  const results = await Promise.allSettled(
    configured.map(async (name) => {
      await SENDERS[name](body, safeTitle);
      return name;
    })
  );

  const delivered = [];
  const failed = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") delivered.push(configured[i]);
    else failed.push({ channel: configured[i], error: String(r.reason?.message || r.reason).slice(0, 300) });
  });

  return { delivered, failed, available: configured };
}

// Reading the other direction. ntfy is not a chat protocol, but a topic accepts
// messages from anyone allowed to publish, so the same page that carries 001's
// words is also where King can type at him. His own messages carry the `robot`
// tag; the caller filters those out so he cannot answer himself in a loop.
async function readTopic({ since, limit = 20, timeoutMs = 12000 } = {}) {
  const base = env("NTFY_URL") || "https://ntfy.sh";
  const topic = env("NTFY_TOPIC");
  if (!topic) return [];
  const token = env("NTFY_TOKEN");
  const url =
    `${base.replace(/\/+$/, "")}/${encodeURIComponent(topic)}/json` +
    `?poll=1&since=${encodeURIComponent(String(since ?? "10m"))}`;
  const res = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`ntfy read ${res.status}`);
  const text = await res.text().catch(() => "");
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const m = JSON.parse(line);
      if (m && m.event === "message") out.push(m);
    } catch {
      // keepalives and open events are not messages; ignore them quietly
    }
  }
  return out.slice(-limit);
}

module.exports = { notify, channels, redact, readTopic, sendNtfy };
