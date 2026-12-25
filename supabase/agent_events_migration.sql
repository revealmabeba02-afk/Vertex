-- ============================================================================
-- Vertex Agent Events — Persistence Migration (STAGING ONLY)
-- ============================================================================
-- Target: staging project wdiiuuopujutpexbwvjm
-- Status: DRAFT — requires owner review before execution
-- ============================================================================

-- 1. Create the agent_events table
CREATE TABLE IF NOT EXISTS public.agent_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_id text NOT NULL,
    task_id text,
    event_type text NOT NULL,
    status text NOT NULL DEFAULT 'info',
    severity text NOT NULL DEFAULT 'info',
    correlation_id uuid,
    evidence jsonb DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    -- Prevent duplicate events with same correlation
    CONSTRAINT unique_correlation UNIQUE (correlation_id, agent_id, event_type)
);

-- 2. Indexes for efficient querying
CREATE INDEX IF NOT EXISTS idx_agent_events_agent_created
    ON public.agent_events (agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_events_task
    ON public.agent_events (task_id) WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_agent_events_type
    ON public.agent_events (event_type);
CREATE INDEX IF NOT EXISTS idx_agent_events_severity
    ON public.agent_events (severity) WHERE severity IN ('error', 'warning');

-- 3. Enable RLS
ALTER TABLE public.agent_events ENABLE ROW LEVEL SECURITY;

-- 4. Revoke all access from anon and authenticated
REVOKE ALL ON public.agent_events FROM public, anon, authenticated;

-- 5. Grant read-only access to authenticated (for admin dashboard)
--    Actual admin check is done at the API level (ADMIN_EMAIL gate)
GRANT SELECT ON public.agent_events TO authenticated;

-- 6. Create server-side insert function (service_role only)
CREATE OR REPLACE FUNCTION public.log_agent_event(
    p_agent_id text,
    p_task_id text DEFAULT NULL,
    p_event_type text DEFAULT 'info',
    p_status text DEFAULT 'info',
    p_severity text DEFAULT 'info',
    p_correlation_id uuid DEFAULT NULL,
    p_evidence jsonb DEFAULT '{}'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_id uuid;
BEGIN
    -- Validate agent_id
    IF p_agent_id IS NULL OR length(trim(p_agent_id)) = 0 THEN
        RAISE EXCEPTION 'agent_id is required';
    END IF;

    -- Insert with duplicate protection
    INSERT INTO public.agent_events (
        agent_id, task_id, event_type, status, severity, correlation_id, evidence
    ) VALUES (
        p_agent_id, p_task_id, p_event_type, p_status, p_severity, p_correlation_id, p_evidence
    )
    ON CONFLICT (correlation_id, agent_id, event_type) DO NOTHING
    RETURNING id INTO v_id;

    -- If conflict (duplicate), return existing ID
    IF v_id IS NULL AND p_correlation_id IS NOT NULL THEN
        SELECT id INTO v_id FROM public.agent_events
        WHERE correlation_id = p_correlation_id
          AND agent_id = p_agent_id
          AND event_type = p_event_type;
    END IF;

    RETURN v_id;
END;
$$;

-- 7. Create read function (authenticated, admin-gated at API level)
CREATE OR REPLACE FUNCTION public.get_agent_events(
    p_limit integer DEFAULT 80,
    p_agent_id text DEFAULT NULL
)
RETURNS TABLE (
    id uuid,
    agent_id text,
    task_id text,
    event_type text,
    status text,
    severity text,
    correlation_id uuid,
    evidence jsonb,
    created_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
    SELECT id, agent_id, task_id, event_type, status, severity, correlation_id, evidence, created_at
    FROM public.agent_events
    WHERE (p_agent_id IS NULL OR agent_id = p_agent_id)
    ORDER BY created_at DESC
    LIMIT LEAST(p_limit, 500);
$$;

-- 8. Revoke execute from anon, grant to authenticated
REVOKE ALL ON FUNCTION public.log_agent_event(text, text, text, text, text, uuid, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_agent_event(text, text, text, text, text, uuid, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.get_agent_events(integer, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_agent_events(integer, text) TO authenticated;

-- 9. Prevent updates and deletes (immutable audit log)
CREATE OR REPLACE RULE no_update_agent_events AS
    ON UPDATE TO public.agent_events DO INSTEAD NOTHING;
CREATE OR REPLACE RULE no_delete_agent_events AS
    ON DELETE TO public.agent_events DO INSTEAD NOTHING;