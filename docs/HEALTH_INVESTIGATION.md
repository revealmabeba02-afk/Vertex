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
