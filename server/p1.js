// P1 - the inbox hunter.
//
// Reads the owner's Gmail over IMAP (never SMTP, so P1 can never send or
// delete mail), groups what is actually there, and asks the text model for a
// short digest: what matters, what needs a reply, and which senders to
// unsubscribe from. Credentials live only in server/.env:
//
//   GMAIL_USER=you@gmail.com
//   GMAIL_APP_PASSWORD=the 16-character Google app password
//   P1_LOOKBACK_DAYS=7        (optional)
//   P1_MAX_MESSAGES=80        (optional)
//
// A Google app password (not your normal password) comes from Google Account
// -> Security -> 2-Step Verification -> App passwords. The account password
// is never asked for and never stored.

const { ImapFlow } = require("imapflow");
const { generateText, hasProvider } = require("./aiText");

const GMAIL_USER = (process.env.GMAIL_USER || "").trim();
const GMAIL_APP_PASSWORD = (process.env.GMAIL_APP_PASSWORD || "").replace(/\s+/g, "");
const LOOKBACK_DAYS = Math.min(Math.max(Number(process.env.P1_LOOKBACK_DAYS) || 7, 1), 30);
const MAX_MESSAGES = Math.min(Math.max(Number(process.env.P1_MAX_MESSAGES) || 80, 10), 200);

// Last digest kept in memory so the admin page can show it again without
// re-reading the mailbox (which is slow and rate limited by Google).
let lastDigest = null;

const JUNK_SENDER = /(noreply|no-reply|donotreply|do-not-reply|newsletter|notifications?|promo|marketing|offers?|deals?|mailer|updates?@|hello@|info@)/i;
const JUNK_SUBJECT = /(\d+% off|sale|deal|offer|promo|newsletter|unsubscribe|limited time|shop now|last chance|free trial|webinar|discount|coupon)/i;
const IMPORTANT_SUBJECT = /(invoice|payment|receipt|order|security|alert|verify|password|bank|paypal|refund|urgent|action required)/i;

function isP1Configured() {
  return Boolean(GMAIL_USER && GMAIL_APP_PASSWORD);
}

function status() {
  return {
    id: "p1",
    label: "P1 Mail",
    configured: isP1Configured(),
    account: GMAIL_USER ? GMAIL_USER.replace(/^(.).*(@.*)$/, "$1***$2") : null,
    hasAi: hasProvider(),
    lookbackDays: LOOKBACK_DAYS,
    maxMessages: MAX_MESSAGES,
    lastDigestAt: lastDigest ? lastDigest.at : null
  };
}

function fromAddress(envelope) {
  const f = envelope && Array.isArray(envelope.from) && envelope.from[0];
  if (!f) return { name: "", address: "" };
  return { name: f.name || "", address: f.address || "" };
}

async function fetchRecentMail() {
  const client = new ImapFlow({
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    auth: { user: GMAIL_USER, pass: GMAIL_APP_PASSWORD },
    logger: false
  });
  const messages = [];
  await client.connect();
  try {
    const since = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
    const lock = await client.getMailboxLock("INBOX");
    try {
      const uids = await client.search({ since }, { uid: true });
      const take = (Array.isArray(uids) ? uids : []).slice(-MAX_MESSAGES);
      if (take.length) {
        for await (const msg of client.fetch(
          take,
          { envelope: true, flags: true, internalDate: true, size: true },
          { uid: true }
        )) {
          const who = fromAddress(msg.envelope);
          messages.push({
            uid: msg.uid,
            from: who.name || who.address,
            address: who.address,
            subject: (msg.envelope && msg.envelope.subject) || "(no subject)",
            date: msg.internalDate ? new Date(msg.internalDate).toISOString() : null,
            seen: msg.flags ? msg.flags.has("\\Seen") : false,
            size: msg.size || 0
          });
        }
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
  return messages;
}

function bucket(messages) {
  return messages.map((m) => {
    const junk = JUNK_SENDER.test(m.address || m.from || "") || JUNK_SUBJECT.test(m.subject || "");
    const important = IMPORTANT_SUBJECT.test(m.subject || "");
    return { ...m, junk: junk && !important, important };
  });
}

async function aiDigest(messages) {
  const rows = messages.slice(0, 70).map((m) => ({
    from: m.from,
    address: m.address,
    subject: m.subject,
    date: m.date ? m.date.slice(0, 10) : null,
    unread: !m.seen,
    junkGuess: m.junk
  }));
  const system =
    "You are P1, the inbox hunter inside Vertex. You read a list of email headers and return ONLY one JSON object, no markdown: " +
    '{"summary": string, "needsReply": [{"from": string, "subject": string, "why": string}], "important": [{"from": string, "subject": string}], ' +
    '"unsubscribe": [{"sender": string, "count": number}], "junkCount": number}. ' +
    "Rules: base everything only on the headers given; never invent an email. summary is 2-4 short sentences. " +
    "needsReply: max 8, only real people or things awaiting an answer. unsubscribe: max 8 senders with the most mail, only marketing/bulk ones. " +
    "Keep every string under 100 characters.";
  const user = `Headers (${rows.length} of ${messages.length} messages, last ${LOOKBACK_DAYS} days):\n` + JSON.stringify(rows);
  // generateText resolves to { text, provider } - take .text, not the object.
  const result = await generateText({ system, messages: [{ role: "user", content: user }], maxTokens: 900, temperature: 0.2, timeoutMs: 45000 });
  const raw = String((result && result.text) || "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("The model did not return a digest.");
  const parsed = JSON.parse(raw.slice(start, end + 1));
  return {
    summary: String(parsed.summary || ""),
    needsReply: Array.isArray(parsed.needsReply) ? parsed.needsReply.slice(0, 8) : [],
    important: Array.isArray(parsed.important) ? parsed.important.slice(0, 10) : [],
    unsubscribe: Array.isArray(parsed.unsubscribe) ? parsed.unsubscribe.slice(0, 8) : [],
    junkCount: Number(parsed.junkCount) || 0
  };
}

// Local fallback: still useful if no AI provider is configured.
function plainDigest(messages) {
  const bySender = new Map();
  messages.forEach((m) => {
    const key = m.junk ? (m.address || m.from || "unknown") : null;
    if (!key) return;
    bySender.set(key, (bySender.get(key) || 0) + 1);
  });
  const unsubscribe = [...bySender.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([sender, count]) => ({ sender, count }));
  const unread = messages.filter((m) => !m.seen).length;
  const junkCount = messages.filter((m) => m.junk).length;
  return {
    summary: `${messages.length} messages in the last ${LOOKBACK_DAYS} days, ${unread} unread, ${junkCount} look like bulk or marketing mail.`,
    needsReply: [],
    important: messages.filter((m) => m.important).slice(0, 10).map((m) => ({ from: m.from, subject: m.subject })),
    unsubscribe,
    junkCount
  };
}

async function runDigest() {
  if (!isP1Configured()) {
    const err = new Error("P1 is not configured. Add GMAIL_USER and GMAIL_APP_PASSWORD to server/.env.");
    err.code = "P1_NOT_CONFIGURED";
    throw err;
  }
  const messages = bucket(await fetchRecentMail());
  let digest;
  let aiError = null;
  if (hasProvider() && messages.length) {
    try {
      digest = await aiDigest(messages);
    } catch (e) {
      aiError = e.message;
      digest = plainDigest(messages);
    }
  } else {
    digest = plainDigest(messages);
  }
  const result = {
    at: new Date().toISOString(),
    account: GMAIL_USER.replace(/^(.).*(@.*)$/, "$1***$2"),
    lookbackDays: LOOKBACK_DAYS,
    total: messages.length,
    unread: messages.filter((m) => !m.seen).length,
    aiError,
    ...digest
  };
  lastDigest = result;
  return result;
}

module.exports = { isP1Configured, status, runDigest, lastDigest: () => lastDigest, __test: { aiDigest, plainDigest, bucket } };
