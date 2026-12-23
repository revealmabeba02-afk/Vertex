// One-time follow-up when a user's free scans for the day run out.
//
// The guard is public.claim_nudge() (supabase/nudge_log.sql): it inserts a
// row exactly once per account and kind, so a restart or a second scan can
// never send this mail twice. Best-effort - it never blocks or fails a scan.
//
// Opt-in with NUDGE_EMAIL_ENABLED=true, and needs RESEND_API_KEY.

const RESEND_API_KEY = (process.env.RESEND_API_KEY || "").trim();
const FROM = (process.env.LINK_ALERT_FROM || "Vertex Scanner <onboarding@resend.dev>").trim();
const SELF_URL = (process.env.PUBLIC_BASE_URL || process.env.SELF_URL || "https://vertex-9s4c.onrender.com").trim().replace(/\/+$/, "");

async function sendEmail(toEmail) {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: FROM,
      to: [toEmail],
      subject: "Your free Vertex scans are used up",
      text:
        "You've used today's free scans on Vertex Chart Scanner.\n\n" +
        "If the read was useful: 10 more reads is R99 (about $4.99) and 20 is R179 - one-time payment, no subscription, credits don't expire.\n\n" +
        `Get more reads: ${SELF_URL}/app#credits\n\n` +
        "Don't want this email? Reply STOP and we won't send it again.\n\n" +
        "Technical analysis only - not financial advice.\n\n" +
        "- Vertex Chart Scanner"
    }),
    signal: AbortSignal.timeout(8000)
  });
  if (!r.ok) {
    console.error("Could not send free-scans-done email:", r.status, await r.text().catch(() => ""));
  }
}

// rpc is the server's supabaseRpc(fnName, args, token) helper.
async function maybeNudge(user, chargeResult, rpc) {
  if (process.env.NUDGE_EMAIL_ENABLED !== "true") return;
  if (!user || !user.email || typeof rpc !== "function") return;
  if (!chargeResult || chargeResult.source !== "free" || chargeResult.free_remaining !== 0) return;
  if (!RESEND_API_KEY) return;
  const claimed = await rpc("claim_nudge", { p_kind: "free_scans_done" }, user.token);
  if (claimed !== true) return;
  await sendEmail(user.email);
}

module.exports = { maybeNudge };
