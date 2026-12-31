// Vertex growth funnel — pure computation over already-fetched admin data.
//
// computeFunnel() turns the raw pieces the stats endpoint already loads
// (link clicks per platform, user list, recent scans, paid summary, pending
// orders) into one honest funnel: clicks -> registrations -> first scans ->
// paying users. Every stage that could not be loaded stays null (rendered as
// "—" by the UI) with a warning — nothing here invents traffic or sales.
//
// Caveats carried in the output notes:
//   - "First scans" / "returning" are derived from the recent-scans window
//     the server fetched (latest 500), not all-time history.
//   - Clicks and registrations cannot be joined per-person (clicks are
//     anonymous), so per-platform conversion is clicks-only; stage
//     conversions are population ratios, labelled as such.

"use strict";

const PLATFORMS = ["tiktok", "instagram", "youtube", "facebook", "direct"];

function pct(part, whole) {
  if (part === null || part === undefined || whole === null || whole === undefined || !whole) return null;
  return Math.round((Number(part) / Number(whole)) * 1000) / 10;
}

function dayKey(d) {
  return d.toISOString().slice(0, 10);
}

function computeFunnel(input) {
  const {
    clicksByPlatform = null, // [{platform,total,last_24h}] | null when unavailable
    totalUsers = null,
    usersList = null, // [{created_at,last_sign_in_at,...}] | null
    recentScans = null, // [{user_id|email,created_at}] latest window | null
    paidSummary = null, // [{user_id,paid_usd,paid_scans,orders_count}] | null
    pendingOrders = null, // [{status,amount_usd,created_at}] | null
    warnings = {},
    now = new Date()
  } = input || {};

  const at = now instanceof Date ? now : new Date(now);
  const todayKey = dayKey(at);
  const weekAgo = new Date(at.getTime() - 7 * 24 * 60 * 60 * 1000);

  // --- Clicks per platform -------------------------------------------------
  let clicks = null;
  if (Array.isArray(clicksByPlatform)) {
    const byPlatform = {};
    let total = 0;
    let last24h = 0;
    for (const row of clicksByPlatform) {
      const p = String((row && row.platform) || "direct").toLowerCase();
      const t = Number(row && row.total) || 0;
      const l = Number(row && row.last_24h) || 0;
      byPlatform[p] = { total: (byPlatform[p] ? byPlatform[p].total : 0) + t, last24h: (byPlatform[p] ? byPlatform[p].last24h : 0) + l };
      total += t;
      last24h += l;
    }
    clicks = { total, last24h, byPlatform };
  }

  // --- Registrations --------------------------------------------------------
  let registrations = null;
  if (totalUsers !== null && totalUsers !== undefined) {
    registrations = { total: Number(totalUsers) || 0, newToday: null, new7d: null };
    if (Array.isArray(usersList)) {
      let newToday = 0;
      let new7d = 0;
      for (const u of usersList) {
        const created = u && u.created_at ? new Date(u.created_at) : null;
        if (!created || !Number.isFinite(created.getTime())) continue;
        if (dayKey(created) === todayKey) newToday += 1;
        if (created >= weekAgo) new7d += 1;
      }
      registrations.newToday = newToday;
      registrations.new7d = new7d;
    }
  }

  // --- Scans: first-time vs returning (within the fetched window) ----------
  let scans = null;
  if (Array.isArray(recentScans)) {
    const counts = new Map();
    for (const s of recentScans) {
      const id = String((s && (s.user_id || s.email)) || "").trim().toLowerCase();
      if (!id) continue;
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    let returning = 0;
    for (const c of counts.values()) if (c >= 2) returning += 1;
    scans = {
      windowScans: recentScans.length,
      activeUsers: counts.size,
      firstTimeUsers: counts.size - returning,
      returningUsers: returning
    };
  }

  // --- Purchases ------------------------------------------------------------
  let purchases = null;
  if (Array.isArray(paidSummary)) {
    let revenue = 0;
    let paidScans = 0;
    let orders = 0;
    for (const row of paidSummary) {
      revenue += Number(row && row.paid_usd) || 0;
      paidScans += Number(row && row.paid_scans) || 0;
      orders += Number(row && row.orders_count) || 0;
    }
    purchases = {
      payingUsers: paidSummary.length,
      orders,
      paidScans,
      revenueUsd: Math.round(revenue * 100) / 100
    };
  }

  // --- Failed / pending payments -------------------------------------------
  let payments = null;
  if (Array.isArray(pendingOrders)) {
    let failed = 0;
    let pending = 0;
    let pendingUsd = 0;
    let sawTerminal = false;
    for (const o of pendingOrders) {
      const status = String((o && o.status) || "").toLowerCase();
      if (status === "pending") { pending += 1; pendingUsd += Number(o.amount_usd) || 0; }
      else if (status === "failed" || status === "expired" || status === "cancelled") { failed += 1; sawTerminal = true; }
    }
    payments = {
      pending,
      pendingUsd: Math.round(pendingUsd * 100) / 100,
      // Only claim a failed count when the source actually carried terminal
      // rows; a pending-only list proves nothing about failures.
      failed: sawTerminal ? failed : null
    };
  }

  // --- Stage conversions + biggest drop ------------------------------------
  const stages = [
    { key: "clicks", label: "Link clicks", value: clicks ? clicks.total : null },
    { key: "registrations", label: "Registrations", value: registrations ? registrations.total : null },
    { key: "firstScans", label: "First scans (window)", value: scans ? scans.firstTimeUsers : null },
    { key: "payingUsers", label: "Paying users", value: purchases ? purchases.payingUsers : null }
  ];
  const conversions = [];
  for (let i = 1; i < stages.length; i += 1) {
    const from = stages[i - 1];
    const to = stages[i];
    conversions.push({
      from: from.key,
      to: to.key,
      fromLabel: from.label,
      toLabel: to.label,
      pct: pct(to.value, from.value)
    });
  }
  let biggestDrop = null;
  for (const c of conversions) {
    if (c.pct === null) continue;
    if (!biggestDrop || c.pct < biggestDrop.pct) biggestDrop = c;
  }

  return {
    at: at.toISOString(),
    clicks,
    platforms: PLATFORMS.map((p) => ({
      platform: p,
      total: clicks && clicks.byPlatform[p] ? clicks.byPlatform[p].total : null,
      last24h: clicks && clicks.byPlatform[p] ? clicks.byPlatform[p].last24h : null
    })),
    registrations,
    scans,
    purchases,
    payments,
    stages,
    conversions,
    biggestDrop,
    unavailable: Object.keys(warnings || {}),
    warnings: warnings || {},
    notes: [
      "First/returning scans are measured inside the latest recent-scans window, not all-time.",
      "Clicks are anonymous; per-person click-to-signup joins do not exist. Stage conversions are population ratios.",
      "A null stage means its source could not be loaded — see warnings. Nothing is estimated."
    ]
  };
}

module.exports = { computeFunnel, PLATFORMS };
