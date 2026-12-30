// Support case workflow layer over the existing support_messages table (P3).
//
// The messages themselves live in Supabase (support_setup.sql). This module
// adds the case discipline on top: keyword categorisation, a state machine
// (new/open/waiting_customer/waiting_owner/resolved/closed), per-case
// history, and refund *recommendations*.
//
// HARD LIMITS, by design:
//   - Case state/history/recommendations are held in an in-memory store and
//     are lost on restart. `persisted:false` is surfaced on every response;
//     nothing here pretends otherwise. Real persistence needs a migration
//     (P1 phase) with owner approval.
//   - A refund recommendation NEVER moves money or credits. It records
//     guidance for the owner; actual refunds/adjustments only happen through
//     the existing owner-approved Approvals endpoints.
//   - No customer reply is ever sent from here. Suggested replies are drafts
//     for the owner (existing AI suggestion on the message row, if any).

"use strict";

const STATES = ["new", "open", "waiting_customer", "waiting_owner", "resolved", "closed"];

const CATEGORY_RULES = [
  { key: "refund", label: "Refund request", test: /\b(refund|money back|chargeback)\b/i },
  { key: "payment", label: "Payment problem", test: /\b(paypal|paid|payment|checkout|order|charged|invoice)\b/i },
  { key: "credits", label: "Missing credits", test: /\b(credit|credits|balance|scans?\s+(missing|gone|not added)|top[\s-]?up)\b/i },
  { key: "failed_scan", label: "Failed scan", test: /\b(scan|chart|image|result|analysis)\b.*\b(fail|error|wrong|blank|stuck|not working|didn'?t work|no signal)\b|\b(failed|error)\b.*\b(scan|chart)\b/i },
  { key: "login", label: "Login problem", test: /\b(log ?in|log ?out|password|sign ?in|locked|access)\b/i }
];

function categorize(text) {
  const t = String(text || "");
  for (const rule of CATEGORY_RULES) {
    if (rule.test.test(t)) return { key: rule.key, label: rule.label };
  }
  return { key: "general", label: "General question" };
}

// Deterministic owner guidance for money-adjacent cases. This is advice for
// the owner, never an action: it tells them what to check and that any money
// movement needs their approval in Approvals.
function refundGuidance(categoryKey) {
  if (categoryKey === "refund") {
    return {
      action: "review_order_then_decide",
      requiresOwnerApproval: true,
      movesMoney: false,
      steps: [
        "Find the customer's order (Finance/Approvals) and check its status and paid_at.",
        "Check whether scans were delivered against that order (History).",
        "Apply the stated refund policy to what was actually delivered.",
        "Owner decides in Approvals — agents never move money."
      ]
    };
  }
  if (categoryKey === "payment" || categoryKey === "credits") {
    return {
      action: "verify_payment_before_crediting",
      requiresOwnerApproval: true,
      movesMoney: false,
      steps: [
        "Check for a pending order under the customer's email (Finance).",
        "Confirm the payment actually landed before any credit is granted.",
        "Failed scans are auto-refunded server-side; paid credits are adjusted only by the owner."
      ]
    };
  }
  return null;
}

function createCaseStore(options) {
  const fs = require("fs");
  const persistFile = options && options.persistFile ? String(options.persistFile) : null;
  const cases = new Map(); // id -> {state, history:[], refundRecommendation}

  // Optional local persistence (same AGENT_EVENTS_PERSIST=local opt-in gate
  // as the engine/scheduler). Loaded once at creation; saved on every
  // mutation. Off by default: `persisted` stays false and state is volatile.
  if (persistFile) {
    try {
      if (fs.existsSync(persistFile)) {
        const saved = JSON.parse(fs.readFileSync(persistFile, "utf8"));
        if (saved && Array.isArray(saved.cases)) {
          for (const c of saved.cases) {
            if (c && c.id) cases.set(String(c.id), { state: c.state || null, history: Array.isArray(c.history) ? c.history : [], refundRecommendation: c.refundRecommendation || null });
          }
        }
      }
    } catch (err) {
      console.error("[SupportCases] Could not load persisted cases:", err.message);
    }
  }
  function save() {
    if (!persistFile) return;
    try {
      const rows = Array.from(cases.entries()).map(([id, v]) => ({ id, state: v.state, history: v.history, refundRecommendation: v.refundRecommendation }));
      fs.writeFileSync(persistFile, JSON.stringify({ cases: rows, savedAt: new Date().toISOString() }), { mode: 0o600 });
    } catch (err) {
      console.error("[SupportCases] Could not persist cases:", err.message);
    }
  }

  function entry(id) {
    if (!id) return null;
    if (!cases.has(id)) {
      cases.set(id, { state: null, history: [], refundRecommendation: null });
    }
    return cases.get(id);
  }

  return {
    persisted: Boolean(persistFile),
    get(id) { return id ? cases.get(id) || null : null; },
    setState(id, state, note) {
      if (!STATES.includes(state)) return { error: `Unknown state: ${state}` };
      const e = entry(id);
      if (!e) return { error: "Case id is required." };
      const from = e.state;
      e.state = state;
      e.history.push({ at: new Date().toISOString(), event: "state_changed", detail: `${from || "new"} -> ${state}${note ? ": " + String(note).slice(0, 200) : ""}` });
      save();
      return { ok: true, state };
    },
    setRefundRecommendation(id, recommendation) {
      const e = entry(id);
      if (!e) return { error: "Case id is required." };
      e.refundRecommendation = {
        recommendation: String(recommendation || "").slice(0, 1000),
        recordedAt: new Date().toISOString(),
        movesMoney: false,
        requiresOwnerApproval: true
      };
      e.history.push({ at: new Date().toISOString(), event: "refund_recommendation_recorded", detail: e.refundRecommendation.recommendation });
      save();
      return { ok: true };
    },
    _size() { return cases.size; }
  };
}

function buildCases(messages, store) {
  const rows = Array.isArray(messages) ? messages : [];
  return rows.map((row) => {
    const id = row && row.id ? String(row.id) : null;
    const text = String((row && row.message) || "");
    const category = categorize(text);
    const saved = id ? store.get(id) : null;
    const hasReply = Boolean(row && (row.reply || row.replied_at));
    const state = saved && saved.state ? saved.state : hasReply ? "open" : "new";
    const history = [
      { at: (row && row.created_at) || null, event: "created", detail: "Customer message received" },
      ...(saved ? saved.history : [])
    ];
    const guidance = refundGuidance(category.key);
    return {
      id,
      email: (row && row.email) || null,
      message: text.slice(0, 1000),
      category,
      state,
      createdAt: (row && row.created_at) || null,
      reply: (row && row.reply) || null,
      // Existing AI suggestion stored on the row by the triage path, if any.
      suggestedReply: (row && (row.ai_suggestion || row.suggestion)) || null,
      suggestedReplyNote: (row && (row.ai_suggestion || row.suggestion)) ? null : "No AI suggestion stored for this case; owner drafts the reply.",
      refundGuidance: guidance,
      refundRecommendation: saved ? saved.refundRecommendation : null,
      ownerApprovalRequired: Boolean(guidance),
      history
    };
  });
}

module.exports = { STATES, categorize, refundGuidance, createCaseStore, buildCases };
