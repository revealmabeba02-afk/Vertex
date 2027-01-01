# Vertex Launch Checklist

**Updated:** 2027-01-01. For step-by-step incident and owner procedures see
[`RUNBOOK.md`](RUNBOOK.md); for evidence see
[`MORNING_REPORT_2027-01-01.md`](MORNING_REPORT_2027-01-01.md),
[`PRODUCTION_AUTH_HOTFIX.md`](PRODUCTION_AUTH_HOTFIX.md) and
[`STAGING_SCAN_PROOF_2027-01-01.md`](STAGING_SCAN_PROOF_2027-01-01.md).

**Live production:** `https://vertex-9s4c.onrender.com`, commit **`44745ce`**
(deployed 2027-01-01 by owner Manual Deploy; `main` = `44745ce`). Includes the
reviewed launch hardening + branch polish from `fix/scanner-session-bounce`:
`/support` returns 200, `/config.js` has no blank PayPal links, first-run
scanner guidance card is live, auth gate passes, and the school sentinel includes
the full site crawl.
Production Supabase ref `xeqxxyamqyocjjgbgjaj`; staging ref
`wdiiuuopujutpexbwvjm` (never cross-connect).

## Safe work completed and deployed (`44745ce`)
- [x] Production auth outage fixed: `/^Bearer\s+(.+)$/i` in `server/server.js`;
      verified with `node scripts/verify-auth-gate.js` (401 session-expired).
- [x] Dead-session chart rescue: IndexedDB `vertex-scan-drafts` + `/login?stay=1`,
      real-browser proven; no auto-submit after login.
- [x] Wrong-side stop/target guard (`validateImageTradePlan`) + local Ollama
      HTTP timeout; failed scans refund automatically.
- [x] `/api/status` chart-scanning check now checks vision configuration, not
      optional market-data keys; `/config.js` filters blank PayPal checkout URLs.
- [x] Public Support & Refunds page (`pages/support.html`, `/support` route,
      footer/auth/legal links, sitemap entry) — **live, HTTP 200**.
- [x] PayPal claim duplicate-notification guard; dead duplicate `/customer`
      route block and stale `README.md`/`customer/README.md` cleaned up;
      `public/app.js.bak-scannerfix` moved to `backups/`.
- [x] F23 support-suggestion EXECUTE grant applied to **production** and
      verified; `support_config.support_secret` confirmed present (length 64).
      F24 columns already existed in production; staging-only alignment applied.
- [x] P1 agent persistence wired as opt-in `AGENT_PERSISTENCE=db`, applied and
      proven on **staging**; **not** enabled in production.
- [x] Local daily file backup task installed (18:30, `Vertex-Daily-File-Backup`)
      plus verified manual backup; school-hours sentinel
      (`scripts/school-readiness-check.js`) runs read-only production checks.
- [x] Offline regression sweep: **32/32 suites, 0 failures**.

## Owner-only gates (cannot be finished by agents)
Ordered by launch impact:

1. [ ] **Real production phone scan** — hard-refresh production browser/PWA,
        log in, upload a clean H1/H4 chart, confirm result + history + charge.
        This is the last real scan proof; staging proof does not substitute.
2. [ ] **Rotate exposed secrets** — Groq key, FXSynapse key, local Command door
        key, personal password pasted in chat; rotate `ADMIN_ENTRY_KEY` if the
        old door segment in git history may have been public. Keep
        `CREDIT_FULFILL_SECRET` ↔ `agent_config.money_secret` and
        `SUPPORT_FULFILL_SECRET` ↔ `support_config.support_secret` matched.
3. [ ] **Database backups** — enable Supabase backups/PITR or schedule a
        verified export of the production project; do a restore drill.
        Local file backups do **not** back up Supabase.
4. [ ] **Email deliverability** — verify `RESEND_API_KEY` / `LINK_ALERT_FROM`,
        receipt delivery to a real inbox, and one owner alert channel.
5. [ ] **Verify WhatsApp number** `+27 67 914 6550` is correct and staffed.
6. [ ] **Optional small real PayPal test** — smallest bundle, claim → verify in
        PayPal → Mark as paid → credits → receipt (refund afterwards if test).
7. [ ] **Admin Overview with real data** — open `/admin` (door → PIN → owner
        login) and confirm briefing, pending orders, buyers, support rows load.
8. [x] **Deploy of branch hardening** — owner approved; merged to `main` as
        `4027de2`, deployed and verified with `node scripts/verify-deploy.js`
        (3/3 steps ok, site crawl 24/24 ok).
9. [ ] **Optional/post-launch:** production P1 agent persistence (separate
        approval + backup), Command hosting decision, GitHub `workflow` scope
        for `.github/workflows/vertex-cloud-agent.yml`, login-events table.

## School-hours automation (read-only)
- `node scripts/school-readiness-check.js` — public HTTP checks, auth-gate
  probe, backup/task state; writes `C:\Users\respo\Vertex-Backups\readiness\latest.md`.
  Never deploys, runs SQL, touches money, or prints secrets.
- `node scripts/site-crawl.js` — read-only internal link/asset audit; exits 1
  on broken routes or blank PayPal checkout links.
- `node scripts/verify-deploy.js` — runs auth-gate probe, readiness sentinel and
  site crawl in one command.
- `powershell -File scripts\backup\install-backup-task.ps1` — daily file backup
  at 18:30 with checksum verification.
