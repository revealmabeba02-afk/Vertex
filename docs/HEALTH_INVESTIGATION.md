# Vertex Health & Error Investigation

Date: 2026-12-27 · Read-only investigation. No production SQL, no data changes, no deploy, no push.

## Key question: live site or local Command?

**Live customer site: healthy from every external check. Local Vertex Command: broken in 4 concrete ways.**

### Live evidence (https://vertex-9s4c.onrender.com)
| Check | Result |
|---|---|
| `GET /api/health` | `200 {"ok":true,"accounts":true,"credits":true,"commit":"34fd766","uptimeSec":23230}` |
| `/`, `/login`, `/signup`, `/app`, `/pay` | all `200` |
| `/config.js` + login page assets | all `200`; Supabase CDN reachable |
| Supabase Auth `/auth/v1/health` | `200 GoTrue v2.200.0` |
| Supabase Auth settings | signup enabled, email enabled, anonymous off, `mailer_autoconfirm=false` |
| Production DB functions (probed via public anon key, read-only) | **51 / 51 present** — the 10 missing on Dec 24 have since been applied |
| Production DB tables (probed via public anon key) | **26 / 26 present** |
| `/command`, `/command/login`, `/command/customers` on live | `302 -> /` (Command is NOT hosted live) |
| Live admin gate | `/admin` 404 without entry key; entry link 200; `/api/admin/*` 401 without admin session |
| Live commit | `34fd766` (2 commits behind `origin/main` `8dbd7fd`; only docs/checklist + admin session-expired link) |

**Users are not deleted by anything found.** Production `auth.users` count can only be read with the owner's Supabase login. The Dec 24 read-only audit recorded 12 users; the DB and auth service are healthy. Your 13 users should still be there.

### Local Vertex Command — confirmed bugs (reproduced locally on 2026-12-27)
1. **Login cannot initialise Supabase.** `command/pages/login.html` fetches `/config.js`, but `server/command.js` has no `/config.js` route → returns 404 HTML → `supabaseClient` stays null → "Supabase not configured." (Reproduced: `command /config.js: 404`.)
2. **PORT collision.** `server/.env` sets `PORT=8777`; `command.js` now prefers `PORT` over `COMMAND_PORT` → Command binds 8777 and fights the backend, or proxies to `127.0.0.1:3000` where nothing listens → `502 Backend unavailable`. (Reproduced.)
3. **Access token expires after ~1 hour with no refresh.** Only `access_token` is stored in `vx_command_token`; no refresh token. Command pages then get `401 Session expired.` (`customers.html` shows "Could not load customers: HTTP 401"; `command.js` redirects to login, which is itself broken by bug 1).
4. **Customers table reads the wrong fields.** `command/pages/customers.html` renders `u.scans` and `u.banned`, but the API returns `pair_scans`, `image_scans`, `balance`, and no `banned` field in the list → scans always 0, banned always "No", and `balance || 0` shows 0 when unknown.
5. **Entry-key gate does not cover Command pages.** `/command` and `/command/*` bypass the entry middleware, and any non-empty `vx_command_entry` cookie is accepted without HMAC verification. Data APIs are still protected by Supabase owner auth (401 verified), so this is a layer-1 security defect, not a data leak.

### Not yet verified (needs owner login)
- Real owner login + `GET /api/admin/users` returning the 13 users.
- Whether `agent_config.admin_email` equals `ADMIN_EMAIL` (`revealmabeba02@gmail.com`) and whether `CREDIT_FULFILL_SECRET` matches DB `billing_secret_ok` — if either mismatches, `/api/admin/users` returns 502 "Could not load users."
- Whether customer login works end-to-end (Supabase Auth is up; `mailer_autoconfirm=false` means signup requires email confirmation — if mail delivery fails, new users can't sign in).

## Recommended fixes (not applied — awaiting go-ahead)
1. Serve `/config.js` (or inline Supabase URL/anon key) in `server/command.js`; then Command login works.
2. In `command.js`, stop preferring `PORT` over `COMMAND_PORT` on local runs (or remove `PORT` from `server/.env`).
3. Store refresh token + refresh session, and redirect to `/command/login` on 401 from every Command page.
4. Fix `customers.html` columns to real API fields; show `—` for unknown balance/scans (no fake zeros).
5. Gate all `/command/*` pages behind a verified HMAC entry cookie (same as main server).

---

## Fixes applied locally (2026-12-27) — awaiting owner review

All five confirmed Command problems were fixed locally; **no deploy, no push, no production SQL or data change.**

| # | Fix | Files |
|---|---|---|
| 1 | Command serves `/config.js` (`window.APP_CONFIG` with Supabase URL/anon key/ready) so the login page initialises Supabase | `server/command.js` |
| 2 | Local Command uses `COMMAND_PORT` (default 3001); platform `PORT` only used when `RENDER=true`. Proxy default now follows the backend's `PORT` from `server/.env` (8777) instead of dead 3000 | `server/command.js` |
| 3 | Login stores access + refresh tokens; shared `command-auth.js` renews expired/401 sessions via Supabase refresh-token grant and redirects to login (clearing tokens) when renewal fails; every Command page uses it | `command/public/command-auth.js` (new), `command/public/command.js`, `command/pages/login.html`, all 11 content pages |
| 4 | Customers table uses real API fields: `balance` (em dash when unknown), `pair_scans + image_scans` (em dash when unknown), `banned` Yes/No/em dash | `command/pages/customers.html` |
| 5 | Entry gate now covers all pages, static assets and API; cookie is HMAC-signed and expiry-checked with constant-time compare; `Secure` only over HTTPS; forged/missing cookies 404 | `server/commandAuth.js`, `server/command.js` |

### Verification evidence
- `node scripts/command-health-check.js` → **42/42 passed** (mock Supabase/backend):
  - listens on COMMAND_PORT (does not steal backend PORT); proxies to backend PORT by default
  - `/config.js` 200; no PIN / no entry key in config
  - `/command`, `/command/login`, static assets and API: 404 without signed cookie; forged cookies 404; valid door 302 + HttpOnly cookie
  - all 12 pages 200 after door; every page loads shared auth helper
  - API: no token 401 "Please log in."; fake token 401 "Session expired."; non-owner 403 "Not authorized."; owner 200 with user list; non-whitelisted 404
  - customers page uses `pair_scans` + `image_scans`, em dash for unknown, no `u.balance||0`
- `node scripts/command-auth-helper-check.js` → **27/27 passed** (offline VM): fresh token, expired-token refresh before request, 401 refresh + single retry, token rotation stored, refresh failure clears tokens + redirects to `/command/login`, no session, non-401 error handling.
- `node scripts/command-browser-check.js` → **21/21 passed** (headless Chrome + mock Supabase/backend):
  - door → `/command/login`; `supabase-js` loaded and `supabaseClient` initialised from `/config.js`; no PIN prompt
  - fresh session: overview shows 13 users; Customers table renders `alpha` (7 / 5 / No) and `beta` (— / — / Yes)
  - expired access + valid refresh: page auto-renews, rotates refresh token, table still renders
  - expired access + rejected refresh: redirects to `/command/login`, both tokens cleared
  - screenshots: `docs/screenshots/command-login.png`, `docs/screenshots/command-customers.png`
- Real `server/.env` run (backend on 8777, Command on 3001, real Supabase auth): Command `/health` 200, `/config.js` `ready=true` (project host `xeqxxyamqyocjjgbgjaj.supabase.co`), door 302 + cookie, login page 200, proxy no token 401 "Please log in.", fake token 401 "Session expired.".
- Regression scripts: `admin-dashboard-check` 9/9, `admin-jobs-check` 7/7, `agent-connector-check` 14/14, `agent-engine-check` 29/29, `agent-scheduler-check` 6/6, `agents-jobs-check` 7/7, `launch-security-check` 10/10, `final-security-corrections-check` 7/7, `f19-security-corrections-check` 12/12.

### Still needs the owner (no credentials available locally)
- Real owner login on `/command/login` with the Supabase owner account and confirmation that **/command/customers lists all 13 users** through the real backend.
- Local run now needs `ADMIN_ENTRY_KEY` in the environment (same as today; `server/.env` has no entry key, so Command fails closed without it):
  `$env:ADMIN_ENTRY_KEY="<your entry key>"; node server.js` (backend, port 8777) and `node command.js` (Command, port 3001), then open `http://localhost:3001/<entry key>`.
- Known cosmetic issue noticed in the customer screenshot (not in the five fixes): `.cmd-bottom-nav` shows unstyled top-right on desktop because the hide-on-desktop rule is missing in `command.css`. Left untouched.
