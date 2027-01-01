# P1 Persistence — design (not executed)

Status: **draft for owner review.** No SQL has been run. Production migration
requires explicit approval + verified backup + maintenance window
(`supabase/FINAL_MIGRATION_ORDER.md`).

## Problem
Agent state lives in memory (`agentEngine.js` arrays, `agentEvents` ring of
300, scheduler PAUSED/FAILURES). Render free-tier sleep/restarts wipe it:
memory, task history, audit trail, pause state, lessons learned — everything
the Elite upgrade built on top.

## Design (draft: `supabase/agent_persistence.sql`)
Three deny-all tables mirroring the exact in-memory shapes:
- `agent_memory_items` — shared + per-agent memory (id/scope/agent/source/content/tags/confidence/verified)
- `agent_task_records` — task queue + history (status/priority/assignee/result)
- `agent_audit_entries` — audit log with jsonb meta (delegation links preserved)
Plus `agent_events_migration.sql` (existing draft) for the event stream.

Access: SECURITY DEFINER RPCs gated by `billing_secret_ok(CREDIT_FULFILL_SECRET)`
— the same pattern as billing. No service-role key. Server writes are
append/upsert by the existing string IDs (`mem-…`, `task-…`), so the migration
of `agentEngine.js` is: write-through on append/upsert, hydrate on boot
(latest N per store, matching current caps), fall back to memory-only when the
RPCs are absent (warnings, never fake persistence).

## Rollout (when approved)
1. Apply to **staging**; verify with read-only queries (counts, RLS flags).
2. Wire `agentEngine` write-through behind env flag; test restart recovery locally/staging.
3. Promote to production in a maintenance window with the code deploy together.
4. Rollback: tables are additive; code falls back to memory if RPCs error.

## Explicitly out of scope here
Support-case states (separate small table later), scheduler pause file
(local opt-in already exists), scan_charge_log (already durable).
