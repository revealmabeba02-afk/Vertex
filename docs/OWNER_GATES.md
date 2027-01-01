# Vertex Owner-Only Gates

**Live production:** `https://vertex-9s4c.onrender.com` (verified commit
`e85097f`, deployed 2027-01-01). Includes first-run scanner guidance, full site
crawl in the school sentinel, and UI accessibility/mobile polish. `main` is at
`accfca8` (ARIA reference fix, pending Render pickup or Manual Deploy).

These gates require your login, your phone, or your money approval. Do them in
this order. Never paste secret values into chat.

After any Render environment change, verify from the repo PC:
```powershell
cd C:\Users\respo\Documents\Vertex-Reconcile
node scripts/verify-deploy.js https://vertex-9s4c.onrender.com
```
Expected: 3/3 steps ok, auth gate 401 session-expired, site crawl 24/24 ok.

---

## 0. SQL verification (owner, read-only first)
**Agents cannot execute production SQL:** this PC has no Supabase DB password,
service-role key or `supabase`/`psql` CLI, and production SQL stays behind your
dashboard login. Here is the exact safe check:

1. Supabase dashboard → project `xeqxxyamqyocjjgbgjaj` → **SQL Editor**.
2. Paste `supabase/READONLY_CATALOG_CHECK.sql` and run it. It is read-only and
   prints only function/table/column names and missing lists — no secrets.
3. Expected: `missing = 0` in every section. If anything is missing, take a
   verified backup first (gate 3), then follow `supabase/FINAL_MIGRATION_ORDER.md`
   (existing-install upgrade: F-19 security, F-19 billing, F-20, F-21, F-22,
   F-23, F-24). Do **not** apply `agent_persistence.sql` to production without a
   separate decision; production currently runs memory-only by design.
4. Staging-only regression tests live in `supabase/tests/*.sql`.

---

## 1. Real production phone scan (most important)
**Why:** staging proof exists, but no authenticated production chart scan has
been recorded yet.

1. Fully close and reopen your phone browser / Vertex PWA (forces fresh code).
2. Open `https://vertex-9s4c.onrender.com/app`, log in with your owner account.
3. Upload a clean, straight-on H1 or H4 chart screenshot (symbol, timeframe
   and price axis visible; not a photo of a screen at an angle).
4. Run one scan and wait for the result.
5. Confirm: BUY/SELL/WAIT result appears, History shows the scan, and your
   free scans / credits changed by exactly 1.

**Done when:** one real production scan completes with a sensible result and
no charge anomaly. If it fails, note the exact on-screen message, time and
charge ID, then follow `docs/RUNBOOK.md` sections 4 and 7.

## 2. Rotate exposed secrets
**Why:** several keys and one personal password were pasted in chat during the
incident and must be treated as compromised.

Rotate in this order (new long random values; update every place that uses them):
1. **Groq API key** — rotate in Groq console → update `GROQ_API_KEY` in Render
   (`vertex-9s4c`) and in `server/.env` locally if used.
2. **FXSynapse API key** — rotate at provider → update `FXSYNAPSE_API_KEY` in
   Render and local env.
3. **Local Command door key** — rotate in local config/env.
4. **Personal password** pasted in chat — change it, and enable 2FA where
   available (email, Supabase, GitHub, Render, PayPal).
5. **Optional `ADMIN_ENTRY_KEY`** — the old admin door path appears in git
   history (`f948702`). If the GitHub repo is/was public, rotate it in Render
   and use the new secret path from `/admin`.

**Keep these pairs matched** (do not rotate one side alone):
- `CREDIT_FULFILL_SECRET` (Render) ↔ `public.agent_config.money_secret` (Supabase)
- `SUPPORT_FULFILL_SECRET` (Render) ↔ `support_config.support_secret` (Supabase)

**Done when:** Render redeployed, `/api/health` ok, `node scripts/verify-deploy.js`
3/3 ok, and you can still log in to `/admin`.

## 3. Database backups (Supabase)
**Why:** the installed `Vertex-Daily-File-Backup` task backs up local files
only — it does **not** back up Supabase production data (`xeqxxyamqyocjjgbgjaj`).

1. In Supabase dashboard → project `xeqxxyamqyocjjgbgjaj` → **Backups**, enable
   Point-in-Time Recovery / scheduled backups if available on your plan.
2. Or take a verified logical export and store it **outside** the repo
   (`C:\Users\respo\Vertex-Backups\db\`). A guarded helper is ready:
   ```powershell
   # One-time interactive setup (owner only):
   supabase login
   supabase link --project-ref xeqxxyamqyocjjgbgjaj
   # Then export + verify (refuses to cross-connect staging/prod):
   powershell -ExecutionPolicy Bypass -File .\scripts\backup\vertex-prod-db-dump.ps1 -ConfirmProductionRef xeqxxyamqyocjjgbgjaj
   ```
3. Do one restore drill into a disposable staging project before trusting it.

**Done when:** at least one verified production database recovery point exists
outside the repository.

## 4. Email deliverability
**Why:** receipt emails and Supabase confirmation emails are unverified.

1. Check Render env `RESEND_API_KEY` and `LINK_ALERT_FROM` (sender). Resend's
   shared `onboarding@resend.dev` sender may only deliver to the account
   owner's mailbox until you verify a domain.
2. Send one real test through the payment flow (gate 6) and confirm the buyer
   receipt **"Your Vertex credits are ready (N scans)"** reaches a real inbox.
3. Confirm at least one owner alert channel delivers (Resend email, ntfy,
   Discord, Telegram or Meta WhatsApp — see `docs/RUNBOOK.md` section 9).

**Done when:** a real receipt and a real owner alert both arrive.

## 5. Verify WhatsApp support number
**Why:** `+27 67 914 6550` is published on `pages/support.html` and
`docs/posting-kit.md` and must be yours and staffed.

1. Open `https://wa.me/27679146550` on your phone.
2. Confirm it opens the correct chat and you can receive messages there.

**Done when:** correct number confirmed and you are able to reply.

## 6. Optional small real PayPal test
**Why:** no real payment-to-credit flow has been proven on production.

1. Buy the smallest bundle (**Taster**, ~$4.99 / R99, 10 scans) with your own
   PayPal via the branded link in the app.
2. In the app, tap **I've paid** (creates a pending order + owner alert +
   support claim ticket; credits nothing yet).
3. Open PayPal and verify the transaction is **Completed** for the exact amount.
4. `/admin` (door → PIN → owner login) → **Pending payments** → **Mark as paid**.
5. Confirm the order leaves Pending, credits increase by 10, and the receipt
   email arrives.
6. If it was only a test, refund inside PayPal and apply a negative admin
   credit adjustment with an audit reason.

**Done when:** verified PayPal → Mark as paid → credits → receipt all worked.

## 7. Admin Overview with real data
1. Open `/admin` (secret door → PIN → owner Supabase login).
2. Confirm Overview briefing, pending orders, buyers, users and Support/Cases
   load real rows with no panel errors.

**Done when:** all admin panels show real data.

## 8. Optional / post-launch
- Production P1 agent persistence: separate approval + backup first, then
  `supabase/agent_persistence.sql` and `AGENT_PERSISTENCE=db` in Render.
- Vertex Command hosting decision (`/command` currently redirects).
- GitHub `workflow` scope to commit `.github/workflows/vertex-cloud-agent.yml`
  (and change `continue-on-error: true` so a red suite actually fails the run).
- Login-events table for true daily login counts.

---

## Quick reference
- Gate readiness check (read-only, honest status): `node scripts/owner-gates-check.js`
- Full ops/incident procedures: `docs/RUNBOOK.md`
- Full launch checklist: `docs/LAUNCH_CHECKLIST.md`
- Deploy + verification wrapper: `node scripts/verify-deploy.js`
- School-hours sentinel report: `C:\Users\respo\Vertex-Backups\readiness\latest.md`
