# Vertex morning report — 2027-01-01

## TL;DR

The production login/scan outage was found, fixed, tested and deployed. A real
authenticated staging chart scan completed end-to-end, including charge,
vision result, refund-on-failure and history verification. Production is live
and healthy. The F23 support-suggestion grant was subsequently applied to production after
the owner said “do it”; the remaining items are owner-only credential/phone
checks and optional P1 persistence.

## Production state

- Live commit: `0f0f6e5`
- Health: `ok=true`, accounts/credits ready
- Status page: `allOk=true`
  - Vertex accounts: true
  - Chart scanning: true
  - Payments: true
  - Q2 assistant: true
- Public pages `/`, `/login`, `/signup`, `/pay`, `/status`: no horizontal
  overflow and 0 console errors in the production browser sweep.
- Production config points to production Supabase
  (`xeqxxyamqyocjjgbgjaj`), not staging.

### Root cause fixed

`server/server.js` had a double-escaped regex:

```js
/^Bearer\\s+(.+)$/i
```

Inside a regex literal, `\\s` matches a literal backslash followed by `s`, not
whitespace. The server therefore failed to recognize normal
`Authorization: Bearer ...` headers and returned the generic login error before
Supabase token validation.

The fixed regex is:

```js
/^Bearer\s+(.+)$/i
```

A safe dummy-token probe now returns:

```text
401 {"error":"Your session has expired. Please log in again."}
```

That is the expected result: the header matched and Supabase rejected the dummy
token. The old production response was `Please log in to scan charts.` before
token validation.

Production deploy sequence:

1. `8c9502f` — full tested branch: auth regex fix, dead-session chart rescue,
   P1 code, staging hardening and tests.
2. `0f0f6e5` — wrong-side trade-plan safety guard plus local Ollama HTTP
   timeout hardening. No production SQL was run.

## Real staging scan evidence

Staging project: `wdiiuuopujutpexbwvjm`.

A dedicated staging-only test user was used; the owner account was not used by
the agent.

Successful scan:

- Scan/charge id: `986374d3-5366-46bc-9f21-d8ba9ebf983e`
- Chart: real US30 M1 screenshot from Downloads
- Vision provider: local `qwen2.5vl:3b` via Ollama
- Duration: about 128 seconds
- Result: `done`, pair `US30.MIC`, bias `Bearish`, confidence 46
- Charge status: `completed`
- Free scans: `2 -> 1`

Failed local-provider attempts were refunded:

- `221e51cf-3405-45fd-9717-38c810da731b`: `free`, `refunded`
- `1ec51277-6042-4166-8c73-4d71c0fd98ac`: `free`, `refunded`

History verification after the F24 schema patch:

- `POST /rest/v1/scan_history` with the server's payload shape: 201
- `GET /api/history`: 200 and returned the row
- `PATCH /api/history/:id/star`: 200
- Follow-up read showed `starred=true`

Detailed evidence: `docs/STAGING_SCAN_PROOF_2027-01-01.md`.

## Safety/quality fix

The local 3B model completed the JSON contract but produced a dangerous sample
plan: a Short with its stop below entry. The pipeline proof is valid, but local
Ollama quality is not customer-grade; Groq/cloud vision remains the production
path.

Added `validateImageTradePlan()` after stop refinement. It rejects wrong-side
stops/targets, fails the job and uses the existing refund path instead of
rendering an invalid trade plan. Regression tests cover the observed Short
case and the Long equivalent.

## Database state

### Staging

Applied and verified:

- G1–G4 + F23 from the prior session
- P1 agent persistence tables/RPCs; `AGENT_PERSISTENCE=db` is enabled in the
  gitignored staging env and hydration/write-through are visible in logs.
- `f24_scan_history_source_starred.sql` after the real scan exposed missing
  `source`/`starred` columns in staging.

### Production

Read-only checks showed:

- `scan_history.source` and `scan_history.starred` already exist; F24 is **not**
  required on production.
- `scan_history` SELECT/INSERT/UPDATE/DELETE policies exist.
- P1 agent persistence tables are absent, as expected; production code remains
  memory-only because `AGENT_PERSISTENCE` is not enabled.
- F23 **was applied to production after the owner's “do it” approval**.
  `system_set_ai_reply(uuid, text, text, text)` now has EXECUTE for `anon`,
  `authenticated`, `postgres` and `service_role`. The function body and its
  internal `support_secret` gate were not changed. Read-only production check
  shows `support_config.support_secret` is present with length 64; an
  end-to-end support draft still requires the matching
  `SUPPORT_FULFILL_SECRET` environment variable in Render.

## Tests

Final full sweep after the safety guard: **32/32 suites passed, 0 failures**.

Highlights:

- scanner auth flow: 23/23
- scanner validation/plan safety: 9/9
- auth storage recovery: 7/7
- command browser: 89/89
- command pages: 81/81
- command health: 48/48
- persistence DB wiring: 13/13
- growth funnel: 23/23
- support cases: 24/24
- scheduler reliability: 21/21

## Current local/staging helpers

- Staging backend: `http://127.0.0.1:8778`
- Current quick tunnel: `https://wearing-morrison-pins-walking.trycloudflare.com`
  - Quick-tunnel URLs can change if cloudflared restarts.
- Staging uses local Ollama only because no Groq/TwelveData key is present in
  `server/.env.staging.local`.
- The staging tunnel and backend were left running for optional phone testing.

## Owner actions when awake

1. **Test production on the phone:** fully close/reopen the browser or PWA,
   log in, upload a clean H1/H4 chart and run one scan. The auth regex bug is
   fixed and production reports `imageScan=true`.
2. If the production scan reports a vision/provider error, check the Groq key
   in Render. A Groq key was present in local production env, but the key
   exposed in chat history should be rotated and replaced.
3. F23 is already applied. If support AI drafts still fail, verify
   `SUPPORT_FULFILL_SECRET` in Render matches `support_config.support_secret`.
4. Do **not** apply F24 to production as a required fix; the columns already
   exist.
5. P1 production persistence remains optional and separate: backup first,
   apply `supabase/agent_persistence.sql`, then set
   `AGENT_PERSISTENCE=db` in Render.
6. Rotate all secrets that were pasted in chat: Groq, FXSynapse, the local
   Command door key and the personal password that was pasted.
7. Optional: add a free TwelveData key to staging/production for live candles
   and the SMC fallback; vision scanning does not require it.

## Git state

- Feature branch: `fix/scanner-session-bounce` at `d34e066`
- Production `main`: `0f0f6e5`
- Intentionally uncommitted: regenerated screenshot binaries,
  `public/app.js.bak-scannerfix`, and the untracked GitHub workflow that needs
  a token with `workflow` scope.
