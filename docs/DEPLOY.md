# Deploying Vertex to Render

One Node/Express process serves the pages and the API. `render.yaml` at the repo
root is the Render Blueprint; it creates the web service `vertex-9s4c`.

Local working copy: `C:\Users\respo\Documents\Vertex-UI-Phase1`
(on this Windows machine My Documents resolves to
`C:\Users\respo\OneDrive\Documents\Vertex-UI-Phase1`).

## What the blueprint already does

From `render.yaml`:

| Setting | Value |
|---|---|
| Service type / name | `web` / `vertex-9s4c` |
| Runtime / plan | `node` / `free` |
| `rootDir` | `server` |
| `buildCommand` | `npm install --no-audit --no-fund` |
| `startCommand` | `node --max-old-space-size=384 server.js` |
| `NODE_VERSION` | `22` |
| `PORT` | `3000` |
| `sync: false` secrets | `FXSYNAPSE_API_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `CREDIT_FULFILL_SECRET`, `SUPPORT_FULFILL_SECRET`, `ADMIN_EMAIL` |

`sync: false` means Render will not invent a value: you supply each one during
Blueprint setup (or in the service's Environment tab before the first deploy).

## Step 1 — Create the GitHub repo and push

One-time login (owner action #1). `gh` 2.74.0 is installed at
`C:\Users\respo\AppData\Local\Programs\gh\gh.exe`, not yet authenticated:

```powershell
& "$env:LOCALAPPDATA\Programs\gh\gh.exe" auth login --web
```

Then from the project root:

```powershell
cd C:\Users\respo\Documents\Vertex-UI-Phase1
git status --short
git add docs/DEPLOY.md
git commit -m "docs: add Render deployment guide"
git branch -M main
gh repo create vertex-9s4c --public --source=. --remote=origin --push
```

If the GitHub repo already exists, replace the last line with:

```powershell
git remote add origin https://github.com/<your-gh-user>/vertex-9s4c.git
git push -u origin main
```

Confirm no secrets are committed (this must print nothing):

```powershell
git ls-files | Select-String '(^|/)\.env$'
```

`.gitignore` already ignores `.env` and `.env.*` while allowing `.env.example`.

## Step 2 — Create the Render service from the blueprint

1. Open <https://dashboard.render.com/> → **New +** → **Blueprint**.
2. **Connect a repository** → GitHub → authorize Render → select `vertex-9s4c`
   (install only the repos Render needs).
3. Render finds `render.yaml` at the repo root. Leave the blueprint name as-is
   (e.g. `vertex`) and click **Apply** / **Create Blueprint**.
4. In the blueprint's environment form, fill in the seven `sync: false` values
   from the table below, then click **Apply** to start the first deploy.
   If you skipped any, go to the service → **Environment**, add them, then
   **Manual Deploy** → **Deploy latest commit**.

## Step 3 — Set the environment variables

Service → **Environment** → **Add Environment Variable**. Copy the values from
your production `server/.env` / Supabase project; never commit them.

| Key | Where to get it / requirements |
|---|---|
| `FXSYNAPSE_API_KEY` | Bearer key from the API Access section of <https://fxsynapseai.com/dashboard>. **Startup required**: the server prints `[FATAL] FXSYNAPSE_API_KEY is not set` and exits without it. |
| `SUPABASE_URL` | Supabase → Project Settings → API → Project URL (bare `https://<ref>.supabase.co`). |
| `SUPABASE_ANON_KEY` | Same page → anon / publishable key. Safe for the browser; used by `public/auth-client.js`. |
| `SUPABASE_SERVICE_ROLE_KEY` | Same page → `service_role` key. **Server-only**; never put it in `public/` or `pages/`. |
| `CREDIT_FULFILL_SECRET` | ≥ 24 chars, must exactly match `public.agent_config.money_secret` seeded by `supabase/agent_money.sql`. Also required by `/api/admin/users` (`adminReadRpc`). |
| `SUPPORT_FULFILL_SECRET` | Must match `public.support_config.support_secret` seeded by `supabase/support_setup.sql` / `supabase/f18_q2_lockdown.sql` (`support_secret_ok()` checks it). Gates Q2 support fulfilment. |
| `ADMIN_EMAIL` | Owner's Supabase Auth email; must also match `agent_config.admin_email`. Every `/api/admin/*` route checks this address. |

Recommended additions in the same **Environment** tab (optional in `render.yaml`,
needed for a fully working public app):

- One vision-capable key so chart scans work: `GROQ_API_KEY`,
  `GEMINI_API_KEY`, `OPENCODE_GO_API_KEY`, or `ANTHROPIC_API_KEY`
  (plus `IMAGE_ANALYSIS_MODEL` / `IMAGE_VISION_GROQ_ONLY=true` if you use Groq).
- `ADMIN_PIN` and `ADMIN_ENTRY_KEY` — long random values; without them
  `/api/admin/*` fails closed and `/admin` + `/brain` return 404.
- `COMMAND_PROXY_SECRET` — a long random value set to the **same** value on
  the backend service and the separate Vertex Command service. Command signs
  every proxied backend call with this secret (`X-Vertex-Command`); the
  browser never sees it. If it is missing or different on either service,
  Command's owner calls fail closed with a 401. `ADMIN_ENTRY_KEY` and
  `ADMIN_EMAIL` are also required on the Command service (it has no PIN).
- `PUBLIC_BASE_URL=https://vertex-9s4c.onrender.com` and
  `CORS_ORIGIN=https://vertex-9s4c.onrender.com` — needed for outbound email,
  webhooks and keepalive.
- `RENDER_API_KEY` — see Step 4.

Do **not** set `VERTEX_ISOLATION=true` on Render; that flag forces loopback and
skips `server/.env` for local tests only.

## Step 4 — Paste the Render API key (owner action #2)

This enables the ops agent and the safe self-upgrade check (`server/opsAgent.js`
and `server/server.js`), which otherwise stay off.

1. Render Dashboard → **Account Settings** → **API Keys** → **Create API Key**
   (e.g. name `vertex-ops`), copy the key once.
2. Service `vertex-9s4c` → **Environment** → add:
   - `RENDER_API_KEY` = `<paste the key>`
   - Optional, for auto-upgrade: `AUTO_DEPLOY_ENABLED=true`,
     `RENDER_SERVICE_ID=<this service's ID from its Render URL>`,
     `UPGRADE_REPO=<your-gh-user>/vertex-9s4c`.
     Default in `server.js` is the older `revealmabeba02-afk/Vertex` /
     `srv-das2umt9fdbs73bkmum0`, so override both when using the new repo.
3. **Save Changes** → **Manual Deploy** → **Deploy latest commit**.

Treat `RENDER_API_KEY` like any other secret: never paste it into a GitHub file,
browser code, or chat.

## Step 5 — Verify the deployment

```powershell
Invoke-RestMethod https://vertex-9s4c.onrender.com/api/health | ConvertTo-Json
```

Expected:

```json
{ "ok": true, "provider": "vertex-feed", "accounts": true, "credits": true, "commit": "<7-char sha>" }
```

- `ok: true` — process booted.
- `accounts: true` — valid `SUPABASE_URL` + `SUPABASE_ANON_KEY`.
- `credits: true` — `CREDIT_FULFILL_SECRET` is set.
- `commit` — Render's `RENDER_GIT_COMMIT`, useful to confirm the live version.

If `accounts` or `credits` is `false`, check the corresponding env var and the
service **Logs** for `[WARN]` / `[FATAL]` lines. On the free plan an idle
instance sleeps; the first request after inactivity can take ~50 seconds to
wake, so retry `/api/health` before assuming a failure.

## Pre-deploy readiness checklist

Before triggering a deploy, confirm every item below. This is the gate that
keeps "finish first, deploy second" honest.

### Code & tests
- [ ] `node scripts/command-pages-check.js` → 78/78 passed
- [ ] `node scripts/command-health-check.js` → 48/48 passed
- [ ] `node scripts/command-browser-check.js` → 87/87 passed
- [ ] `node scripts/agent-connector-check.js`, `agent-engine-check.js`,
      `agent-scheduler-check.js`, `delegation-e2e-check.js` all green
- [ ] `node scripts/launch-security-check.js`, `f18-q2-lockdown-check.js`,
      `f19-security-corrections-check.js`, `final-security-corrections-check.js` all green
- [ ] No secrets printed in logs or committed (`git diff` reviewed)

### Backend env vars (Render `vertex-9s4c`)
- [ ] `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
- [ ] `CREDIT_FULFILL_SECRET`, `SUPPORT_FULFILL_SECRET` (match Supabase seeded secrets)
- [ ] `ADMIN_EMAIL` (must equal `agent_config.admin_email`)
- [ ] `COMMAND_PROXY_SECRET` (long random; **same value** on Command service)
- [ ] `ADMIN_ENTRY_KEY` (long random hidden door segment)
- [ ] `ADMIN_PIN` + `ADMIN_PIN_BACKUP` (long random; fail-closed if missing)
- [ ] `FXSYNAPSE_API_KEY` (or another vision key)
- [ ] `PUBLIC_BASE_URL`, `CORS_ORIGIN` set to the production origin
- [ ] `NODE_ENV=production`
- [ ] PayPal-only confirmed: `PAYPAL_ONLY` is hardcoded `true` in `server.js`

### Command service env vars (separate Render service)
- [ ] `COMMAND_PROXY_SECRET` (same value as backend)
- [ ] `ADMIN_ENTRY_KEY` (same value as backend)
- [ ] `ADMIN_EMAIL` (same value as backend)
- [ ] `SUPABASE_URL`, `SUPABASE_ANON_KEY`
- [ ] `VERTEX_BACKEND_URL` pointing at the backend service

### Security
- [ ] Rotate the local dev `ADMIN_ENTRY_KEY` used during testing (it was exposed
      in chat); never reuse it in production
- [ ] Rotate `COMMAND_PROXY_SECRET` if it was ever printed or shared
- [ ] No `ADMIN_PIN`/`ADMIN_ENTRY_KEY` left as the local dev value
- [ ] `/api/admin/*` returns 401 without a valid owner session + proof

### Agent system
- [ ] All 9 agents connect on startup (`[AgentScheduler] Started: ...` in logs)
- [ ] Schedules fire: 001 hourly, 002 daily, 004 every 30 min
- [ ] Owner has verified `/command/workforce` live (9 nodes, 5 lines, Run now,
      delegation, stop/start, pause/resume)
- [ ] Agent events/memory/tasks are in-memory (reset on deploy) — owner aware;
      Supabase migration `supabase/agent_events_migration.sql` available but
      **not applied** (requires owner approval)

### Customer Vertex
- [ ] Customer app and Command are separate services on one Vertex Core
- [ ] PayPal-only mode active (Binance/bank/peach disabled)
- [ ] No real payment/order tests run against production

### Not yet in scope (post-launch)
- [ ] Persist agent events/memory/tasks to Supabase (migration ready, owner approval needed)
- [ ] Wire sub-agent role tools (q2/q3/p1/opencode/support) to deeper live data
- [ ] GitHub token lacks `workflow` scope — `.github/workflows/vertex-cloud-agent.yml`
      left untracked; push separately if desired

## Owner checklist

Only two interactive actions are required from you; everything else above is
configuration:

1. `gh auth login --web` (one browser sign-in to GitHub).
2. Paste the Render API key into `RENDER_API_KEY` in the Render service
   Environment tab (after creating the key in Render Account Settings → API Keys).

All seven blueprint secrets come from your existing `server/.env` / Supabase and
FXSynapse accounts — no new accounts are needed for them.
