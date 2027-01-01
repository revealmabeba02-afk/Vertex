# Production auth hotfix — Bearer regex incident

Date: 2027-01-01

## Symptom

Customers could see the scanner message:

> Your session has expired. Please log in again, then press Scan — your chart and timeframe are still here.

The client-side refresh/retry path was present, but authenticated API calls still failed. A real phone screenshot from 2026-12-31 15:44 showed this state.

## Root cause

`server/server.js` contained a double-escaped regex literal:

```js
/^Bearer\\s+(.+)$/i
```

Inside a regex literal, `\\s` matches a literal backslash followed by `s`, not whitespace. A normal header such as `Authorization: Bearer <token>` therefore did not match. `requireUser` returned the generic `Please log in to scan charts.` response before calling Supabase.

The same typo existed in `intrusionUser()`.

Git inspection showed the bad pattern in `e6db712`, `7e40a64`, `da79318` and `main`. The client session-bounce fix was correct but could not compensate for the server rejecting the header shape itself.

## Safe black-box proof

A deliberately invalid Bearer token was sent to the balance endpoint. No real token, customer account or secret was used.

Before the fix on production:

```text
PROD https://vertex-9s4c.onrender.com
401 {"error":"Please log in to scan charts."}
```

After the fix on local staging:

```text
STAGING http://127.0.0.1:8778
401 {"error":"Your session has expired. Please log in again."}
```

The staging response proves the header now matches and the request reaches Supabase token validation.

## Fixes

- Feature branch: `fix/scanner-session-bounce`
  - `f241dd1` preserves the chart/timeframe/request id through an explicit login round-trip and restores it after login.
  - `ed6b542` fixes both Bearer regexes, counts local Ollama in the scan-availability gate, makes Ollama timeout/token budget configurable, and adds regression assertions.
- Minimal production hotfix branch: `hotfix/bearer-auth-regex`
  - `f5fdcde` changes only the two regexes and adds `scripts/bearer-auth-regex-check.js`.

## Staging end-to-end evidence

A dedicated staging-only test user was used (not the owner account).

1. Real Supabase password login succeeded.
2. `GET /api/credits/balance` returned `balance=0 free=2`.
3. A real US30 M1 chart screenshot was uploaded.
4. `POST /api/analyze-image` returned `202` with scan id `221e51cf-3405-45fd-9717-38c810da731b`.
5. Polls returned `running` until the local Ollama 7B provider failed after about 310 seconds.
6. The staging database showed the matching charge:

```text
charge_id: 221e51cf-3405-45fd-9717-38c810da731b
source: free
status: refunded
```

The failed local-provider scan therefore did not consume the test account's free scan. This proves authentication, upload, charging, job execution, failure handling and refund. It does **not** prove a successful vision result; the local CPU Ollama model remains too slow for the full chart prompt. A free Groq key remains the intended production-quality vision path.

## Deployment record

The owner approved the **full tested branch**. It was merged to `main` as
`8c9502f` and production updated to that commit.

Post-deploy verification on 2027-01-01:

```text
HEALTH ok=True commit=8c9502f accounts=True credits=True
STATUS allOk=True: Vertex accounts, Chart scanning, Payments, Q2 assistant
CONFIG production Supabase ref=True, staging ref=False, imageScan=true
AUTH PROBE 401 {"error":"Your session has expired. Please log in again."}
PASS: Bearer auth gate reaches token validation.
PAGES /, /login, /signup, /pay, /status: no horizontal overflow, 0 console errors
```

The dummy-token probe now reaches Supabase validation, proving the regex outage is gone.

A second owner-approved production deploy followed at `0f0f6e5` with the
wrong-side trade-plan safety guard and local-Ollama HTTP timeout hardening.
Post-deploy verification again reported `ok=true`, the expected auth-gate 401,
and `allOk=true` for accounts, chart scanning, payments and Q2.

Production database notes remain unchanged:

- F23 (`f23_support_suggestion_restore.sql`) is applied to staging but **not** production. A read-only production grant check shows `system_set_ai_reply` currently has EXECUTE only for `postgres`/`service_role`, not `anon`/`authenticated`, so support AI suggestions remain broken until F23 is applied.
- F24 (`f24_scan_history_source_starred.sql`) was needed on staging and is applied there. A read-only production check shows production already has `scan_history.source` and `scan_history.starred`, so F24 is not required there.
- P1 `agent_persistence.sql` is applied to staging but **not** production; production has none of the three agent persistence tables and code stays memory-only unless `AGENT_PERSISTENCE=db` is explicitly set and the SQL is applied.

The full authenticated staging scan, refund and history evidence is recorded in
`docs/STAGING_SCAN_PROOF_2027-01-01.md`.

## Post-deploy verification command

```bash
node scripts/verify-auth-gate.js https://vertex-9s4c.onrender.com
```

Then run one real authenticated chart scan with an account that has a free scan or credit.
