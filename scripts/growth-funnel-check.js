// Growth funnel unit checks (P2). Exercises server/growthFunnel.js with
// stub data only — proves the math and the honest-null behaviour; it does
// NOT prove production data (that needs the authenticated endpoint test).

"use strict";

const { computeFunnel } = require("../server/growthFunnel");

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed += 1; console.log("  ok  " + name); }
  else { failed += 1; console.log("FAIL  " + name + (extra ? " — " + extra : "")); }
}

const now = new Date("2026-12-28T12:00:00Z");

// 1. Everything unavailable -> all stages null, no invented numbers.
{
  const f = computeFunnel({ warnings: { clicks: "unavailable" }, now });
  check("empty: clicks null", f.clicks === null);
  check("empty: registrations null", f.registrations === null);
  check("empty: scans null", f.scans === null);
  check("empty: purchases null", f.purchases === null);
  check("empty: payments null", f.payments === null);
  check("empty: conversions all null pct", f.conversions.every((c) => c.pct === null));
  check("empty: biggestDrop null", f.biggestDrop === null);
  check("empty: warnings surfaced", f.unavailable.join(",") === "clicks");
  check("empty: platforms show nulls (not zeros)", f.platforms.every((p) => p.total === null));
}

// 2. Full data -> math.
{
  const f = computeFunnel({
    now,
    clicksByPlatform: [
      { platform: "tiktok", total: 200, last_24h: 50 },
      { platform: "instagram", total: 100, last_24h: 10 },
      { platform: "direct", total: 20, last_24h: 0 }
    ],
    totalUsers: 40,
    usersList: [
      { created_at: "2026-12-28T01:00:00Z" },
      { created_at: "2026-12-25T01:00:00Z" },
      { created_at: "2026-11-01T01:00:00Z" }
    ],
    recentScans: [
      { user_id: "a", created_at: "2026-12-28T02:00:00Z" },
      { user_id: "a", created_at: "2026-12-28T03:00:00Z" },
      { user_id: "b", created_at: "2026-12-27T02:00:00Z" },
      { user_id: "c", created_at: "2026-12-27T02:00:00Z" }
    ],
    paidSummary: [
      { user_id: "a", paid_usd: 19.99, paid_scans: 150, orders_count: 2 },
      { user_id: "b", paid_usd: 4.99, paid_scans: 10, orders_count: 1 }
    ],
    pendingOrders: [
      { status: "pending", amount_usd: 8.99 },
      { status: "pending", amount_usd: 4.99 },
      { status: "expired", amount_usd: 8.99 }
    ]
  });
  check("clicks total 320", f.clicks.total === 320, String(f.clicks.total));
  check("tiktok clicks 200 / 50 last24h", f.platforms[0].total === 200 && f.platforms[0].last24h === 50);
  check("youtube clicks null (no rows -> unknown, shown as null)", f.platforms.find((p) => p.platform === "youtube").total === null);
  check("registrations: today 1, 7d 2", f.registrations.newToday === 1 && f.registrations.new7d === 2, JSON.stringify(f.registrations));
  check("scans: 3 active, 2 first-time, 1 returning", f.scans.activeUsers === 3 && f.scans.firstTimeUsers === 2 && f.scans.returningUsers === 1, JSON.stringify(f.scans));
  check("purchases: 2 paying, 3 orders, $24.98", f.purchases.payingUsers === 2 && f.purchases.orders === 3 && f.purchases.revenueUsd === 24.98, JSON.stringify(f.purchases));
  check("payments: 2 pending $13.98, failed 1 (terminal row present)", f.payments.pending === 2 && f.payments.pendingUsd === 13.98 && f.payments.failed === 1, JSON.stringify(f.payments));
  // conversions: clicks320->reg40 = 12.5%; reg40->first2 = 5%; first2->paying2 = 100%
  check("conversion clicks->registrations 12.5%", f.conversions[0].pct === 12.5, JSON.stringify(f.conversions[0]));
  check("conversion registrations->firstScans 5%", f.conversions[1].pct === 5);
  check("conversion firstScans->paying 100%", f.conversions[2].pct === 100);
  check("biggest drop is registrations->firstScans", f.biggestDrop && f.biggestDrop.to === "firstScans", JSON.stringify(f.biggestDrop));
}

// 3. Pending-only orders -> failed stays null (honest), never 0-by-assumption.
{
  const f = computeFunnel({ now, pendingOrders: [{ status: "pending", amount_usd: 5 }] });
  check("pending-only: failed null", f.payments.failed === null);
}

// 4. Zero denominators -> null pct, no NaN/Infinity leaks.
{
  const f = computeFunnel({ now, clicksByPlatform: [], totalUsers: 0, usersList: [], recentScans: [], paidSummary: [] });
  check("zero stages: pcts null-finite", f.conversions.every((c) => c.pct === null));
  check("zero clicks total is a real 0 (data loaded)", f.clicks.total === 0);
}

console.log(`\n${passed + failed} checks: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
