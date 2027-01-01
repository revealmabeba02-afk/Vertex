# Vertex Ops & Incident Runbook

**Audience:** the owner (King) and any agent helping him. No coding background
assumed. Follow the numbered steps in order; do not improvise production SQL or
money actions.

**Last reviewed:** 2027-01-01. Evidence for the current production state comes
from `docs/MORNING_REPORT_2027-01-01.md`,
`docs/PRODUCTION_AUTH_HOTFIX.md` and
`docs/STAGING_SCAN_PROOF_2027-01-01.md` (all 2027-01-01).

> **Golden rules**
> 1. Never run SQL against production without a verified backup and an
>    approved maintenance window (see section 10).
> 2. Never credit a PayPal payment from the buyer's claim alone. Verify the
>    money in PayPal first, then use **Mark as paid**.
> 3. Never paste real secrets (keys, PINs, the admin door path, database
>    secrets) into chat, docs or screenshots. This runbook deliberately does
>    not contain them.
> 4. If a step says "owner only", an agent may prepare and verify but the
>    owner performs or explicitly approves the action.

---

## 0. Current version state (read this first)

| Item | Value at time of writing |
|---|---|
| Production site | <https://vertex-9s4c.onrender.com> |
| Production Render service | `vertex-9s4c` (free plan, Node 22, root dir `server/`) |
| **Live production commit** | **`0f0f6e5`** ("Deploy scan plan safety guard and local vision timeout hardening") |
| Production Supabase project ref | `xeqxxyamqyocjjgbgjaj` |
| Staging Supabase project ref | `wdiiuuopujutpexbwvjm` |
| Working branch | `fix/scanner-session-bounce` |
| Branch HEAD at time of writing | `1e85992` (four docs/verification commits ahead of `0f0f6e5`; no code differences in those commits) |
| `main` / `origin/main` | `0f0f6e5` |

**Expect drift.** During this documentation pass the local working tree
contained additional **uncommitted** launch hardening (see section 12 and the
launch checklist). Another session may commit or deploy it after this file was
written. Before any incident action, check what is actually live:

```powershell
# 1) What commit does the live site report?
Invoke-RestMethod https://vertex-9s4c.onrender.com/api/health |
  Select-Object ok, commit, uptimeSec, accounts, credits | ConvertTo-Json

# 2) What is the local checkout looking at?
cd C:\Users\respo\Documents\Vertex-Reconcile
git log --oneline -5
git status --short
```

If the live `commit` is newer than `0f0f6e5`, use the live code and its
`git show <commit>:...` contents as the source of truth; this runbook may lag by
one hardening batch.

---

## 1. "Is the site down?" — `/api/health` vs `/api/status`

These two endpoints answer different questions. Do not confuse them.

### 1.1 `/api/health` — is the Node process alive and configured?

```powershell
Invoke-RestMethod https://vertex-9s4c.onrender.com/api/health | ConvertTo-Json
```

Example shape:

```json
{
  "ok": true,
  "provider": "vertex-feed",
  "accounts": true,
  "credits": true,
  "commit": "0f0f6e5",
  "nodeVersion": "v22.x",
  "uptimeSec": 1234
}
```

- `ok: true` — the Express process booted and is answering. It performs **no
  external calls** and spends no quota.
- `accounts: true` — `SUPABASE_URL` and `SUPABASE_ANON_KEY` are present and
  well-formed (not placeholders, not a service-role key). This is a
  configuration check, **not** a live database query.
- `credits: true` — `CREDIT_FULFILL_SECRET` is set. Again, configuration only.
- `commit` — the `RENDER_GIT_COMMIT` Render deployed (7-char SHA). Use this to
  confirm which version is live.
- `uptimeSec` — seconds since the last process start. A very small number after
  a deploy or a free-tier wake is normal.

If the site does not answer at all, wait for a cold start (section 2) and
retry before declaring an outage.

### 1.2 `/api/status` — are the four downstream systems reachable?

```powershell
Invoke-RestMethod https://vertex-9s4c.onrender.com/api/status |
  ConvertTo-Json -Depth 5
```

This is the public status page data (`/status`). It is cached for 60 seconds
and runs four checks in parallel:

| Check | What it actually tests |
|---|---|
| **Vertex accounts** | A live unauthenticated request to Supabase REST root; any HTTP status below 500 counts as up. |
| **Chart scanning** | **Version-dependent — read the warning below.** |
| **Payments** | In PayPal-only mode: `CREDIT_FULFILL_SECRET` is set and PayPal is configured (handle or branded link). There is no PayPal endpoint to ping because claims are manual. |
| **Q2 assistant** | A tiny live AI text request (Gemini/Anthropic provider). Cached 10 minutes, including failures. |

`allOk: true` means all four report OK. The public payload deliberately omits
detail strings; the owner-only `/api/admin/health` endpoint includes them.

> **Important caveat about "Chart scanning" on production `0f0f6e5`.**
> In the `0f0f6e5` code this check pinged **FXSynapse market-data reachability**,
> not the vision provider. So on the current production build the status page
> can show **Chart scanning: green even when Groq/vision is broken**. A
> post-`0f0f6e5` uncommitted hardening change replaces this with a
> vision-*configuration* check (Groq/OpenCode-Go/Gemini/Anthropic/Ollama key
> present) and reports whether candle enrichment has a market-data key. Even
> that newer check only verifies configuration — **no status check proves a
> real chart scan succeeds**. Proof is one of:
> - a real scan in the app,
> - admin **Test API / key check** (`/api/admin/key-check`),
> - admin **image self-test** (`/api/admin/image-self-test`, optionally
>   `?probe=1`), or
> - the staging scan evidence in `STAGING_SCAN_PROOF_2027-01-01.md`.

### 1.3 Safe auth-gate probe (the 2027-01-01 outage test)

After any auth-related deploy, run the dummy-token probe. It uses no real
account, token or scan:

```powershell
cd C:\Users\respo\Documents\Vertex-Reconcile
node scripts/verify-auth-gate.js https://vertex-9s4c.onrender.com
```

Healthy result: HTTP 401 with
`{"error":"Your session has expired. Please log in again."}`.
That means the `Authorization: Bearer ...` header was recognized and Supabase
rejected the dummy token. The old outage returned
`{"error":"Please log in to scan charts."}` *before* token validation.

---

## 2. Render cold starts, sleeps and deploys

- The service is on the **free plan**. It sleeps after roughly 15 minutes
  without inbound HTTP traffic. The first request after sleep can take
  **about 30–60 seconds** (the deploy guide says ~50 s). The browser may show
  a loading state or an initial timeout; **retry `/api/health` once or twice
  with a long timeout** before treating it as down.
- A GitHub Actions workflow (`.github/workflows/keepalive.yml`) pings
  `/api/health` every 10 minutes with up to 3 attempts to keep the instance
  awake. Scheduled GitHub runs can be delayed by GitHub load, and GitHub may
  pause scheduled workflows on inactive repositories; if the site is slow
  after a quiet period, a cold start is the likely cause.
- The server also self-pings `/api/health` every 10 minutes while it is awake;
  this cannot wake a frozen free instance by itself.
- **Deploy:** pushes to `main` deploy via the Render blueprint service
  `vertex-9s4c` if auto-deploy is enabled; otherwise use Render Dashboard →
  service → **Manual Deploy → Deploy latest commit**. Watch the **Logs** tab
  during boot. A missing required variable produces a `[FATAL]`/`[WARN]` line
  in the log (the process exits if no market-data/vision key family is set —
  see section 7).
- After every deploy verify: `/api/health` shows the new commit,
  `/api/status` is sensible, the auth-gate probe returns the expected 401, and
  (ideally) one real scan succeeds.
- Render free instances also restart on deploy and may restart under memory
  pressure (`--max-old-space-size=384`). In-memory state (error feed, agent
  memory, image jobs, PayPal claim dedupe) resets on restart. Durable data is
  in Supabase.

---

## 3. Admin access (door, PIN, owner login)

Admin actions require **all three** layers:

1. **The secret door.** The admin pages return 404 to everyone unless the
   browser first opens the exact secret path whose segment equals the Render
   `ADMIN_ENTRY_KEY` value (`https://vertex-9s4c.onrender.com/<ADMIN_ENTRY_KEY>`).
   Opening it sets an HttpOnly entry cookie and redirects to `/admin`.
   - This runbook intentionally does **not** print the door segment. The old
     `docs/LAUNCH_CHECKLIST.md` (commit `f948702`) did print one; it remains in
     git history. If the GitHub repository is or was public, treat that segment
     as exposed and rotate `ADMIN_ENTRY_KEY` (section 11).
   - An already-signed-in owner can instead use the in-app **Open admin**
     action (`POST /api/admin/enter`), which sets the same entry cookie for the
     owner account.
2. **The admin PIN.** `/admin` shows a PIN lock. The PIN matches
   `ADMIN_PIN` or the backup `ADMIN_PIN_BACKUP` (constant-time compare).
   Wrong PIN returns `401 Wrong PIN`. The unlock cookie is HttpOnly and
   time-limited.
3. **The owner Supabase session.** Data APIs additionally require a logged-in
   user whose email equals `ADMIN_EMAIL` (which must equal
   `agent_config.admin_email` in the database).

Money routes (Mark as paid, credit adjust, ban) require the PIN cookie **or** a
valid Vertex Command proxy proof, on top of the owner session.

If `/admin` says "Unlock /admin with the PIN first" on a button press, refresh
`/admin`, enter the PIN again, and retry.

---

## 4. Failed scans and refunds

### 4.1 What the system does automatically (normal behavior)

For every image scan (`POST /api/analyze-image`, aliased `/api/scan`):

1. The server checks vision providers are configured; if none is, it returns
   **503 before charging anything**.
2. It charges up front through the database `use_scan()` RPC: today's free
   scan first (2/day, reset at midnight UTC), otherwise one paid credit. The
   charge row is `scan_charge_log` with a charge id equal to the scan/job id.
3. A background job runs vision, validates the trade plan
   (`validateImageTradePlan()` rejects wrong-side stops/targets), saves the
   result and history.
4. **On any failure** the job is marked `failed`, the server calls
   `refund_scan_secure` for that exact charge, and writes a row to
   `scan_failures` with the reason. The refund RPC is idempotent and refuses
   completed or already-refunded charges, so retries cannot double-refund.
5. A lease sweep also refunds pending charges whose processing lease expired
   (e.g. the process restarted mid-scan), but never an active lease or a
   completed result.

So a failed scan should return the free scan or credit automatically. The
staging proof (2027-01-01) verified two failed local-provider attempts ended
`status=refunded` and free scans were not consumed.

### 4.2 What to do when a customer reports a failed scan

1. **Ask for the exact on-screen message, time (with timezone), and their
   email.** Ask them to retry once with a clean, cropped H1/H4 chart
   screenshot (not a photo of a screen at an angle). Many failures are image
   quality or a transient provider error.
2. **Look at the evidence, newest first:**
   - Admin dashboard briefing card — it names failed-scan count in 48 h and
     the top reason (from `admin_scan_failure_summary`).
   - Admin → error feed (`/api/admin/errors`, also shown in the Command
     Center) — last 200 in-memory errors/warnings.
   - Render service **Logs** — search for `Image job <id> failed`,
     `All vision providers failed`, `Scan refund failed`, or the charge id.
   - Supabase table **`scan_failures`** — one row per failed scan with
     `reason`.
   - Supabase table **`scan_charge_log`** — confirm the matching charge
     `status` (`completed`, `refunded`, `pending`).
3. **If the charge is `refunded`:** tell the customer the scan was not
   consumed and to retry; no money action is needed.
4. **If the charge is still `pending` or the log shows "Scan refund failed" /
   "Scan refund needs attention":**
   - Do **not** run raw refund SQL. The supported money path is the admin
     **Credits adjustment** (`POST /api/admin/credits/adjust`, available in the
     admin UI), which calls `admin_adjust_credits_secure` with the server
     secret and writes `admin_audit_log`.
   - After confirming the charge in `scan_charge_log`, add the equivalent
     compensation: **+1 credit per lost paid scan** (1 credit = 1 scan), or
     the bundle amount if several scans were lost, with a clear reason such
     as `Goodwill refund for failed charge <id>`. Free daily scans are
     tracked separately; if a free scan was wrongly consumed and the
     automatic refund did not restore it, compensate with a credit.
   - If the automatic refund itself is broken (RPC missing/permission
     error), treat it as an incident: capture the Render log line and follow
     section 10/11 before any database change.
5. **If many users fail at once:** suspect the vision provider (section 7) or
   a deploy regression. Check `/api/health` commit and consider rolling the
   code back on Render to `0f0f6e5` (or the last known-good commit).
6. **Deep diagnostics (owner):** in `/admin`, use **Test API / key check**
   (`/api/admin/key-check?fresh=1` forces a live probe; results cache 5
   minutes) and the **image self-test** (`/api/admin/image-self-test`; upload
   a chart to run the real pipeline without charging a user; add
   `?probe=1` to time each model). The self-test response includes the latest
   8 `scan_failures` rows.

### 4.3 Refunding real PayPal money

The app has **no PayPal refund API**. If a buyer was charged real money and is
entitled to a refund:

1. Issue the refund inside **PayPal itself** (transaction → **Refund**).
2. If credits were already granted and should be taken back, use the admin
   credit adjustment with a **negative** delta (the database floors the
   balance at zero) and an audit reason referencing the PayPal refund.
3. The support case **"refund recommendation"** button only saves a
   recommendation note (`movesMoney: false`). It never moves money.

---

## 5. PayPal claim → verify → Mark as paid → credits/receipt

PayPal is the only customer-facing payment method (`PAYPAL_ONLY = true`
hardcoded in `server.js`). Bank transfer, Peach, Yoco and Binance paths are
disabled in the customer UI/API.

### 5.1 What the buyer experiences (and what the code does)

1. Buyer opens **Credits**, picks a bundle (for example **Taster**, about
   $4.99 / R99 for 10 scans; **Starter**, about $8.99 / R179 for 20).
2. The PayPal button calls `/api/credits/checkout-open`, which creates (or
   reuses) a real **pending** `credit_orders` row before any payment. Nothing
   is credited.
3. Buyer pays on PayPal (branded fixed-price link, or PayPal.Me when
   configured) and returns to click **I've paid**
   (`/api/credits/paypal-claim`).
4. The claim:
   - reuses the buyer's recent pending order for that bundle (one open order
     per bundle per ~10-minute window),
   - sends the owner a **"001: PayPal payment claimed"** notification
     (email/ntfy/WhatsApp depending on configuration), and
   - creates a **support ticket** titled `PAYPAL PAYMENT CLAIM` with the
     account email, order id, amount hint and buyer note, so a missed push
     can't lose the sale.
   - A post-`0f0f6e5` uncommitted change adds an in-memory duplicate-claim
     guard (one notification/ticket per order/key/hour). The database order
     reuse already prevented duplicate pending orders.
5. **The claim never credits anything.** The amount shown in the claim is a
   hint from the order record, not proof of payment.

### 5.2 Owner procedure for every claim

1. Open **PayPal** and find the transaction. Match:
   - exact amount and currency,
   - buyer email / name / note,
   - approximate time and order id.
   Confirm the PayPal payment is **Completed** (not pending/eCheck) and not
   already refunded.
2. Open **`/admin`** (door → PIN → owner login, section 3) → **Payments /
   Pending payments** (or the pending-orders card). The dashboard shows
   pending order count and total value; the note there repeats: *pending
   orders are claims, not revenue*.
3. Find the matching order and click **Mark as paid**. The server:
   - requires the owner session + PIN,
   - calls `admin_mark_order_paid_secure(p_order_id, p_secret)` with
     `CREDIT_FULFILL_SECRET`,
   - adds the bundle's scans to the buyer's balance (idempotent per order),
   - sends the buyer a receipt email (below).
4. **Verify after marking:** the order leaves Pending, appears in **Buyers /
   revenue**, the buyer's credit balance rises by the bundle scan count, and
   the buyer receives **"Your Vertex credits are ready (N scans)"**.
5. If the claim's order could not be created (the notification says so),
   verify PayPal, then use the admin **credit adjustment** to add the bundle
   scans manually with an audit reason, and reply to the support ticket.

### 5.3 Receipt email behavior

- Receipts are sent **only after** Mark as paid, by `sendReceiptEmail()` via
  **Resend** (`RESEND_API_KEY`). Sending is best-effort: a mail failure never
  rolls back the credits; it only logs `Could not send receipt email`.
- The default sender is `Vertex Scanner <onboarding@resend.dev>` unless
  `LINK_ALERT_FROM` is set. With Resend's shared/test sender, delivery to
  addresses other than the Resend account owner's mailbox can be restricted
  until a domain is verified. Treat "buyer received receipt" as unverified
  until a real purchase test proves it (section 11).
- If `RESEND_API_KEY` is missing, Mark as paid still works; no receipt is
  sent.

### 5.4 Secret dependency for payments

`CREDIT_FULFILL_SECRET` in Render must exactly match
`public.agent_config.money_secret` in Supabase. If it does not, Mark as paid
and credit adjustments fail with database `Not authorized` / 502 errors.
Verify without printing either value (compare in a password manager or a
masked SQL/Render view), and rotate together if needed.

---

## 6. Support inbox and the F23 secret mismatch

### 6.1 How support works

- Customer messages go through `POST /api/support` →
  `create_support_message` and land in the admin **Support / Cases** inbox.
  The customer sees their own thread under **Help**
  (`/api/support/mine`).
- After the message is saved, the server fire-and-forget generates a
  deterministic or AI **draft suggestion** and stores it with
  `system_set_ai_reply(...)`. Q2 **never sends** to customers automatically;
  the owner reviews and clicks send.
- The owner's send action is `POST /api/admin/support/:id/reply` (owner
  session + PIN + `SUPPORT_FULFILL_SECRET`), which calls
  `admin_send_support_reply`.

### 6.2 The F23 grant (already fixed in production)

The F21 security sweep accidentally removed EXECUTE on
`system_set_ai_reply(uuid, text, text, text)`; migration
`f23_support_suggestion_restore.sql` restores that grant. The function's
internal `support_secret_ok(p_secret)` gate was never removed.

- F23 was applied to **staging**, then to **production on 2027-01-01 after
  the owner said "do it"**. Production verification shows EXECUTE for
  `anon`, `authenticated`, `postgres` and `service_role`.
- Do not re-run or replace the function body. The grant-only migration is
  idempotent, but production SQL still follows section 10.

### 6.3 Symptom: AI drafts do not appear (secret mismatch)

If `SUPPORT_FULFILL_SECRET` in Render does **not** match
`support_config.support_secret` in the database:

- Customer messages still save normally (the draft step is after the save).
- No AI suggestion appears on the case.
- Render logs contain:
  `Support AI reply save failed: ... Not authorized`
  (the database raises `Not authorized` from `support_secret_ok`).
- Manually sending a reply also fails: the UI shows
  `Could not send that reply.` and the log shows the same authorization
  error, because both paths present the same secret.

**Fix (owner action):**

1. In Supabase SQL Editor (owner login), read the stored secret value from
   `support_config.support_secret` (the 2027-01-01 read-only check reported
   length **64**). Do not paste it into chat.
2. In Render → `vertex-9s4c` → Environment, set
   `SUPPORT_FULFILL_SECRET` to that exact value, Save, and redeploy/restart.
3. Send a test support message from a test account and confirm a draft
   appears and a manual reply sends.
4. If the owner prefers to rotate the secret instead, update **both** sides
   to a new long random value in the same maintenance window: update
   `support_config.support_secret` in Supabase (production write — backup
   first, section 10) and `SUPPORT_FULFILL_SECRET` in Render, then redeploy.

If the env var is simply absent, the server logs a startup `[WARN]` and
skips draft generation entirely; manual replies also return
`Support reply sending is not configured.`

---

## 7. Groq / vision provider outage

### 7.1 How vision is selected (current code)

`server/imageAnalysis.js` builds a provider race in
`analyzeChartImage()`:

- Providers: OpenCode-Go/SubQ, OpenCode-Go Gemini, Google Gemini, Anthropic
  Claude, **Groq** (default model `qwen/qwen3.8-27b`, override with
  `GROQ_VISION_MODEL`), and local **Ollama** (`OLLAMA_VISION_MODEL`).
- `IMAGE_VISION_GROQ_ONLY` defaults to **`true`**. When a Groq key is present
  and this flag is not `"false"`, **only Groq is raced**. If Groq fails, the
  **Q4 free-provider swarm** gets one fallback attempt. The other cloud
  providers and local Ollama do **not** join the race in this mode.
- If `IMAGE_VISION_GROQ_ONLY=false`, every configured provider races and the
  first valid JSON wins; Q4 runs only if all fail.
- Local Ollama is therefore a last resort on **staging** (which has no Groq
  key) and on production only if the Groq-only flag is turned off and
  `OLLAMA_VISION_MODEL` is set. The 2027-01-01 staging test proved the
  plumbing with local `qwen2.5vl:3b`, but its output quality was **not
  customer-grade** (wrong-side stop); the safety validator now rejects such
  plans and refunds instead of showing them.
- If no vision provider is configured at all, the scan route returns
  `503 image_scan_unavailable` **before charging**.

### 7.2 Symptoms and triage

| Customer/log symptom | Likely cause | Action |
|---|---|---|
| "Chart-photo reading isn't switched on yet" (`image_scan_unavailable`) | No vision key/env on the service | Check `GROQ_API_KEY` (and friends) in Render; redeploy after adding. |
| `401/403`, "not authorized" | Bad/revoked Groq key | Re-check key; rotate if exposed (the Groq key pasted in chat history should be rotated — section 11). |
| `402`, "out of credit" | Groq/account billing | Top up or switch provider. |
| `429`, "rate limited" | Free-tier/rate cap | Wait and retry; reduce scan load; consider another provider. |
| `503` / timeouts / "took too long" | Provider overload or slow model | Retry; check status; use key-check/self-test; consider setting `IMAGE_VISION_GROQ_ONLY=false` with a second provider key. |
| "couldn't read that screenshot" / invalid JSON | Image or model output issue | Ask for a cleaner chart; the job still refunds. |
| `All vision providers failed: ...` in Render logs | The aggregated provider errors | Read the first non-timeout error; it names the failing provider/status. |

Diagnostics, in order:

1. `/api/status` and `/api/admin/health` (remember the chart caveat in 1.2).
2. Admin **key check** (`/api/admin/key-check?fresh=1`).
3. Admin **image self-test** with a real chart (`/api/admin/image-self-test`,
   and `?probe=1` for per-model timings). This does not charge a user.
4. Render logs for the exact provider status and the scan/job id.
5. Confirm the Render env matches the intended provider strategy
   (Groq-only vs multi-provider) and that a deploy did not drop a variable.

A vision outage does **not** corrupt accounts or charges: failed jobs refund
automatically and write `scan_failures`.

---

## 8. FXSynapse and TwelveData (market data is optional for scanning)

- **Chart image scanning does not require FXSynapse or TwelveData.** Vision
  reads the screenshot; candle enrichment and the SMC engine use market-data
  keys when present and fall back to the built-in rule-based SMC engine
  (`server/smcEngine.js` / `twelveData.js`) when they are not.
- **Boot caveat:** the server exits with `[FATAL]` if **none** of
  `FXSYNAPSE_API_KEY`, `TWELVEDATA_API_KEY`, or `OLLAMA_VISION_MODEL` is set.
  Production has `FXSYNAPSE_API_KEY`, so this is not currently a problem.
- `FXSYNAPSE_API_KEY` is the primary candle/symbol data key and also feeds
  the watcher/symbol tools. A free **TwelveData** key
  (`TWELVEDATA_API_KEY`) is an optional fallback for live candles and the SMC
  fallback; it is not needed for vision scans.
- If FXSynapse is down or its key is removed, image scans should still
  complete with fallback candles; the **old** status check on `0f0f6e5`
  could nevertheless report "Chart scanning" down because it pinged FX.
  Treat that specific red as a market-data issue, not automatically a vision
  outage, and verify with a self-test.

---

## 9. Where logs, errors and failure records live

| What you need | Where it is | Retention / caveat |
|---|---|---|
| Live server logs, deploy/boot output, provider errors | Render Dashboard → `vertex-9s4c` → **Logs** | Captures stdout/stderr; `logError()` also mirrors here. Render free-tier log history is limited by the dashboard. |
| Recent runtime errors/warnings as JSON | `GET /api/admin/errors` (owner only; mounted in `server/agentsRoutes.js`, ring buffer `server/errorFeed.js`) | In-memory, newest first, max 200; **reset on every restart/deploy**. |
| Intrusion/abuse events and auto-kick state | `GET /api/admin/intrusions` and the admin security panel | In-memory; resets on restart. |
| Failed scan reasons | Supabase table **`scan_failures`**; admin summary RPC `admin_scan_failure_summary(p_hours => 48)`; admin briefing; self-test's last 8 rows | Durable in Supabase. Written best-effort with the user's token. |
| Money/charge state | Supabase **`scan_charge_log`**, **`credit_orders`**, **`credit_balances`**, **`admin_audit_log`** | Durable. Use these to settle "was I charged/refunded/credited?" |
| Scan history/stars | Supabase **`scan_history`** (has `source`, `starred` on production) | Durable. |
| Support threads/drafts | Supabase **`support_messages`**; admin Support/Cases UI | Durable. |
| Agent events/jobs | `/api/admin/agent-events`, `/api/admin/agent-jobs` | In-memory unless `AGENT_PERSISTENCE=db` + `agent_persistence.sql` (off on production). |
| Local development logs | The terminal running `node server.js` / `scripts/run-staging-local.ps1` | Local only; the staging tunnel/backend from the morning report may have been stopped. |
| Owner push/email alerts | `server/notify.js` channels: Resend email, ntfy, Discord, Telegram, WhatsApp (Meta) | A channel is active only when its env vars are set; messages are secret-redacted before sending. |

There is no on-disk application log file in the repo; `*.log` files are
excluded from file backups.

---

## 10. Backup scripts and restore overview

All backup scripts are in `scripts/backup/` and operate on the **working
folder**, not the database.

### 10.1 File backup (code, docs, scripts, SQL)

```powershell
cd C:\Users\respo\Documents\Vertex-Reconcile

# Create a timestamped, checksummed backup and verify it immediately
powershell -ExecutionPolicy Bypass -File scripts\backup\vertex-backup.ps1 `
  -Label "pre-sql-window" -Verify
```

- Destination: `C:\Users\respo\Vertex-Backups\Vertex-Reconcile_<timestamp>_<label>\`
- Excludes `node_modules`, `.git`, `*.log`, `*.tmp`, and the local agent
  state file.
- Writes `backup-manifest.json` (file count, size, git commit/branch) and
  `backup-checksums.json` (SHA-256 per file), and appends to
  `C:\Users\respo\Vertex-Backups\backup-history.json`.

Verify an existing backup:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\backup\vertex-verify.ps1 `
  -BackupPath "C:\Users\respo\Vertex-Backups\Vertex-Reconcile_2027-01-01_..."
```

Two local Windows scheduled tasks are installed under the owner's profile
(interactive logon only, no stored password):

| Task | Schedule | What it does |
|---|---|---|
| `Vertex-Daily-File-Backup` | 18:30 daily | Runs `vertex-backup.ps1 -Label scheduled-daily -Verify` (section 10.1). |
| `Vertex-School-Readiness` | 07:15 and 15:30 daily | Runs `scripts/school-readiness-check.js` (read-only production HTTP + auth-gate + backup checks) and writes `C:\Users\respo\Vertex-Backups\readiness\latest.md`. |

Install/remove with `scripts\backup\install-backup-task.ps1` and
`scripts\install-school-sentinel.ps1` (`-Remove`). A `/support` WARN in the
sentinel simply means the public support route has not been deployed yet.

### 10.2 Restore (never overwrites the live folder directly)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\backup\vertex-restore.ps1 `
  -BackupPath "C:\Users\respo\Vertex-Backups\Vertex-Reconcile_2027-01-01_..."
# Optional: -TargetDir "C:\Users\respo\AppData\Local\Temp\opencode\restore-test"
```

The restore first verifies checksums, then copies into a **new** target
directory (a temp folder under the approved temp area by default). Inspect
the restored files, then copy only what is needed into the live folder. This
is a file restore; it does not restore Supabase data.

### 10.3 Retention

```powershell
# Preview what would be removed:
powershell -ExecutionPolicy Bypass -File scripts\backup\vertex-retention.ps1 -DryRun
# Apply:
powershell -ExecutionPolicy Bypass -File scripts\backup\vertex-retention.ps1
```

Policy: keep 7 daily, up to 4 weekly and 3 monthly recovery points, and
always keep the newest backup that was marked verified.

### 10.4 Database backup — the gap the owner must close

`scripts/backup/vertex-db-export.ps1` is a **staging-only template**
(default project `wdiiuuopujutpexbwvjm`). It only prints the
`supabase db dump` workflow and requires a Supabase CLI login and
`pg_dump`; it is not a scheduled production backup and must not be pointed at
production without explicit owner approval.

**File backups do not back up Supabase.** Before any production SQL window,
the owner must ensure at least one of:

- Supabase project **Backups / Point-in-Time Recovery (PITR)** enabled
  (Pro plan feature; check the current Supabase plan), or
- a verified logical export (`pg_dump` / `supabase db dump`) of the
  production project stored outside the repo.

A quarterly restore drill into a disposable staging project is recommended.

---

## 11. Production SQL migration safety

The authoritative order and rollback rules are in
`supabase/FINAL_MIGRATION_ORDER.md`. Summary for incidents:

1. **Backup first.** Verify a current Supabase backup/PITR or logical dump
   exists (section 10.4). Take a fresh file backup with `-Verify`.
2. **Use one combined maintenance window** for SQL and the matching code
   deploy. The current server calls the hardened RPCs
   (`refund_scan_secure`, `admin_mark_order_paid_secure`,
   `admin_adjust_credits_secure`, `admin_send_support_reply`,
   `credit_order_by_email`, ...). Old manual RPCs are revoked and fail
   closed during cutover; do not leave a long code/SQL gap.
3. **Apply in the documented order.** Fresh installs run the numbered
   sequence; existing installs take the reviewed F-19 → F-24 window. Do not
   re-run old setup files unless they have been audited — several historical
   files are not the current source of truth. Never restore the retired Whop
   functions/webhook or the old refund/reply grants.
4. **Current production database state (verified 2027-01-01):**
   - F23 support grant: **applied to production** and verified.
   - F24 (`scan_history.source` / `starred`): **not needed on production** —
     both columns already exist; F24 was staging/older-install alignment.
   - P1 agent persistence (`agent_persistence.sql`): **not applied** to
     production; the three agent tables are absent and
     `AGENT_PERSISTENCE` is not enabled, so production agents run in memory.
     Enabling it is a separate owner-approved project: backup → apply
     `supabase/agent_persistence.sql` → set `AGENT_PERSISTENCE=db` in Render
     → deploy → verify hydration/write-through.
5. **Verify after the window:** the read-only catalog audit, the SQL test
   files listed in `FINAL_MIGRATION_ORDER.md`, `/api/health`, `/api/status`,
   the auth-gate probe, one support draft/reply test, and one money-path
   read (pending orders load). Confirm `CREDIT_FULFILL_SECRET` matches
   `agent_config.money_secret` and `ADMIN_EMAIL` matches
   `agent_config.admin_email` without printing secrets.
6. **Rollback:** roll code back only to a version that calls the hardened
   functions (e.g. redeploy `0f0f6e5`). Keep the SQL; old manual
   support/refund calls are expected to stay denied. Never recreate revoked
   grants to "fix" an incident — use the supported secret-gated RPCs and
   admin UI.

---

## 12. Owner-only gates and secret hygiene

These cannot be completed by an agent alone. Current status is stated
honestly; see the launch checklist for the checkbox version.

1. **Real phone production scan — NOT yet proven.** The 2027-01-01 evidence
   is a real scan against **staging**, plus a production dummy-token auth
   probe and a no-overflow browser sweep. No authenticated production chart
   scan has been recorded. Steps: fully close/reopen the phone browser or
   PWA (so the new session code loads), log in as the owner, upload a clean
   H1/H4 chart, run one scan, and confirm result + history + no charge
   anomaly. If it fails, capture the time, message and screenshot and use
   sections 4/7.
2. **Optional small real PayPal test — NOT done.** No real payment test has
   been run against production. Recommended: buy the smallest bundle
   (Taster ≈ $4.99/10 scans) with the owner's own PayPal, then exercise
   claim → PayPal verification → Mark as paid → credits → receipt email.
   Refund in PayPal afterwards if it was only a test, and adjust credits if
   needed.
3. **Database backups** — enable Supabase backups/PITR or schedule verified
   exports; run a file backup with `-Verify`; do one restore drill.
4. **Email deliverability** — confirm `RESEND_API_KEY` and the sender
   (`LINK_ALERT_FROM` or the Resend default); verify a receipt reaches a real
   customer-style inbox (or verify a Resend domain to escape the shared
   sender restriction); confirm at least one owner alert channel
   (email/ntfy/WhatsApp) actually delivers a test.
5. **Rotate exposed secrets** (several were pasted in chat history during
   the incident): the **Groq** key, **FXSynapse** key, the local Command door
   key, and the owner's personal password that was pasted. Also rotate
   `ADMIN_ENTRY_KEY` if the old door path from the pre-rewrite
   `LAUNCH_CHECKLIST.md` is considered exposed (it is in git history; the
   deploy guide creates a **public** GitHub repo by default). After any
   rotation update Render and the local `.env` as applicable, redeploy, and
   verify health/admin. Keep `CREDIT_FULFILL_SECRET` ↔
   `agent_config.money_secret` and `SUPPORT_FULFILL_SECRET` ↔
   `support_config.support_secret` matched.
6. **WhatsApp number** — the public support/contact number currently
   published is **`+27 67 914 6550`** (`27679146550` in
   `pages/support.html` and `docs/posting-kit.md`). The owner must confirm it
   is his current number and that the WhatsApp deep link opens the right
   chat. Owner **alert** WhatsApp (Meta Cloud API) is optional and only
   active when `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` and
   `WHATSAPP_TO` are all set; outside Meta's 24-hour window an approved
   template is required. If WhatsApp alerts are not wanted, leave those
   variables unset and rely on email/ntfy.
7. **Admin Overview with real data** — open `/admin` after the owner login
   and confirm the briefing, pending orders, buyers, users and support
   panels load real rows (a panel error usually names the missing migration).
8. **Optional / post-launch:** P1 agent persistence (section 11.4), a free
   TwelveData key, the Vertex Command hosting decision (`/command`
   currently redirects), committing `.github/workflows/vertex-cloud-agent.yml`
   (the GitHub token needs the `workflow` scope), and a login-events table
   for true daily-login counts.

### 12.1 Local ops bridge (optional)

The old checklist's bridge is still available: on the PC running OpenCode,

```powershell
node scripts/opencode-bridge.js
```

forwards admin-chat escalations to the local OpenCode session and posts
replies back. It requires `OPENCODE_BRIDGE_SECRET` to match the server
environment. This is unrelated to the customer scan/payment path.

---

## 13. Quick command reference

```powershell
# Production health (no auth, no external dependencies)
Invoke-RestMethod https://vertex-9s4c.onrender.com/api/health | ConvertTo-Json

# Production public status (60 s cache)
Invoke-RestMethod https://vertex-9s4c.onrender.com/api/status |
  ConvertTo-Json -Depth 5

# Safe auth-gate probe (dummy token only)
cd C:\Users\respo\Documents\Vertex-Reconcile
node scripts/verify-auth-gate.js https://vertex-9s4c.onrender.com

# Run all 32 offline check suites with real exit codes
$failed=@(); $passed=0
Get-ChildItem scripts\*-check.js | Sort-Object Name | ForEach-Object {
  & node $_.FullName *> $null
  if ($LASTEXITCODE -eq 0) { $passed++ } else { $failed += $_.Name }
}
"PASSED $passed/32"; $failed

# Verified file backup before a change window
powershell -ExecutionPolicy Bypass -File scripts\backup\vertex-backup.ps1 -Label "manual" -Verify

# Restore drill into temp (never overwrites the live folder)
powershell -ExecutionPolicy Bypass -File scripts\backup\vertex-restore.ps1 `
  -BackupPath "C:\Users\respo\Vertex-Backups\<one-backup-folder>"
```

Individual suites can be run directly, e.g.
`node scripts/scanner-auth-flow-check.js` or
`node scripts/launch-security-check.js`.

> Note: `.github/workflows/vertex-cloud-agent.yml` loops the same check files
> but currently uses `continue-on-error: true` and only echoes `FAILED:`, so a
> green GitHub run is **not** proof that all suites passed. Use the local
> loop above (which respects exit codes) or read the workflow log lines.

---

## 14. Incident checklist (printable)

1. Is it one user or everyone? Ask for email/time/message; check
   `/api/status` and `/api/health` (commit + uptime).
2. Cold start? Wait 60–90 s and retry health.
3. Auth problem? Run `verify-auth-gate.js`; expected 401 session-expired
   message.
4. Scan problem? Check `scan_failures`, `scan_charge_log`, `/api/admin/errors`,
   Render logs; confirm refund; compensate via admin credit adjustment only.
5. Vision outage? Key-check + image self-test + provider logs; rotate/top up
   or switch provider; failed scans refund automatically.
6. Payment claim? Verify in PayPal first → Mark as paid → confirm credits +
   receipt. Never credit on the claim alone.
7. Support drafts missing? Compare `SUPPORT_FULFILL_SECRET` with
   `support_config.support_secret`; F23 grant is already in production.
8. Database/SQL needed? Stop. Backup/PITR first, read
   `FINAL_MIGRATION_ORDER.md`, one reviewed window, verify after.
9. After resolution: note the incident in `docs/` (date, symptom, root cause,
   action, evidence) and update this runbook if a step was wrong or missing.
