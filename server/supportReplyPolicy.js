// F-18 Q2 containment policy.
//
// Q2 is not allowed to send a customer-facing message. Every deterministic or
// AI support result is a private draft for the owner to review and send.
//
// This module is deliberately pure so it can be tested without Supabase, an AI
// provider or a customer record.

function planSupportReply({ result, autoSendEnabled = false } = {}) {
  if (!result || typeof result.reply !== "string") return null;
  const reply = result.reply.trim();
  if (!reply) return null;

  const canAutoSend = autoSendEnabled === true && result.confidence === "high";
  if (canAutoSend) {
    return { p_reply: reply, p_suggestion: null };
  }
  return { p_reply: null, p_suggestion: reply };
}

module.exports = { planSupportReply };
