# Staging real-scan proof — 2027-01-01

## Scope

This was a real authenticated scan against the staging backend
(`wdiiuuopujutpexbwvjm`) using a dedicated staging-only test user, not the
owner account. It used the real US30 M1 chart screenshot from
`C:\Users\respo\Downloads\WhatsApp Image 2026-12-29 at 18.37.22.jpeg`.

No production database rows were created by this test.

## Authentication and billing proof

The first API attempt exposed and helped diagnose the production Bearer regex
outage. After the server-side regex fix, the staging flow completed:

- Supabase password login: OK
- `GET /api/credits/balance`: `balance=0 free=2`
- `POST /api/analyze-image`: `202`
- Successful scan id: `986374d3-5366-46bc-9f21-d8ba9ebf983e`
- Charge id matches scan id
- `scan_charge_log.status`: `completed`
- `free_scans_remaining`: `2 -> 1`

Two earlier failed local-Ollama attempts were also checked:

- `221e51cf-3405-45fd-9717-38c810da731b`: `source=free`, `status=refunded`
- `1ec51277-6042-4166-8c73-4d71c0fd98ac`: `source=free`, `status=refunded`

So failed vision jobs did not consume the test account's free scans.

## Vision result

The successful run used the local `qwen2.5vl:3b` Ollama model after the HTTP
timeout path was corrected. Server log:

```text
Image analysis answered by Ollama local
Image job 986374d3-... done
```

Poll result:

```text
FINAL_STATUS done elapsedMs=127679
pair=US30.MIC
bias=Bearish
confidence=46
```

The pipeline is therefore proven end-to-end:

```text
login -> balance -> upload -> charge -> vision -> job result ->
completed charge -> history schema -> history API -> star
```

## Quality caveat and safety guard

The local 3B model completed the JSON contract but produced a dangerous level
in this sample:

```text
Short entry: 50395.11
stop:        50387.85  (below entry; a Short stop must be above entry)
target:      50380.59
```

This proves the plumbing, not customer-grade analysis quality. The production
primary path remains Groq/cloud vision; local Ollama is only a slow last-resort
fallback.

A new `validateImageTradePlan()` guard now rejects wrong-side stops/targets
after stop refinement. Such a result fails the job and follows the existing
refund path instead of rendering an invalid trade plan. Regression checks
cover the observed Short case and the Long equivalent.

## History schema fix

The successful scan's charge/result path completed, but the history insert
failed because staging `scan_history` had only the original columns:

```text
id, user_id, pair, timeframe, bias, signal, created_at
```

The current server inserts `source`, and `/api/history` selects `starred`.

Applied to staging:

```text
supabase/f24_scan_history_source_starred.sql
```

After the patch, the same payload shape used by the server was verified:

```text
POST /rest/v1/scan_history -> 201
GET  /api/history          -> 200, count=1
PATCH /api/history/:id/star -> 200
GET  /api/history          -> starred=true
```

Production was checked read-only afterward: `scan_history.source` and
`scan_history.starred` already exist there, so F24 is staging/older-install
alignment only. Production still needs F23's execute-grant restore through the
owner-approved production SQL window; P1 agent tables are absent there as
expected while `AGENT_PERSISTENCE` remains off.
