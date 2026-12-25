# Agent Event Persistence Design (Local Only)

## Problem
`server/agentEvents.js` stores events in an in-memory array (`AGENT_EVENTS`). On process restart, all events are lost. The admin dashboard then shows "No activity yet" for every agent until new events accumulate.

## Proposed Solution (NOT YET IMPLEMENTED IN PRODUCTION)

### Database table (requires migration approval)
```sql
CREATE TABLE IF NOT EXISTS public.agent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent text NOT NULL,
  ok boolean NOT NULL DEFAULT true,
  text text NOT NULL DEFAULT '',
  ms integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_events_agent_created
  ON public.agent_events (agent, created_at DESC);
ALTER TABLE public.agent_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_events FROM public, anon, authenticated;
-- service_role only (server-side writes)
```

### Application changes (local design)
1. Modify `agentEvents.js` to:
   - Keep in-memory ring buffer for fast reads (current behavior).
   - On `logAgentEvent()`, also fire-and-forget an async INSERT to Supabase using the service role key (if available) or anon key + RPC.
   - On startup (if `SUPABASE_READY`), load the last 300 events from `agent_events` into the in-memory buffer.
2. Add a Supabase RPC `log_agent_event(p_agent, p_ok, p_text, p_ms)` that inserts with service-role-only access.
3. Add a Supabase RPC `get_agent_events(p_limit)` that returns newest-first.

### Safety constraints
- No writes to production until owner approves the migration.
- Local implementation uses a JSON file (`server/.agent-events.local.json`) for development only.
- The design does not change any existing production schema.

### Current status
- Design document only. No migration executed. No production changes.
- Local file-based persistence can be enabled via `AGENT_EVENTS_PERSIST=local` env var for development testing.
