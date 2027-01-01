-- ============================================================================
-- Vertex P1 — agent persistence
-- ============================================================================
-- Status: APPLIED TO STAGING on 2027-01-01 and activated with
-- AGENT_PERSISTENCE=db (hydration + write-through verified in logs and the
-- stub-RPC check). NOT APPLIED TO PRODUCTION. Production rollout still needs
-- explicit owner approval, a verified backup + maintenance window, and the
-- matching code deploy (see FINAL_MIGRATION_ORDER.md).
--
-- Purpose: replace in-memory-only agent state (agentEngine.js: SHARED_MEMORY,
-- AGENT_MEMORY, TASK_QUEUE/TASK_HISTORY, AUDIT_LOG; agentEvents ring buffer)
-- with durable tables so workforce memory/tasks/audit survive restarts and
-- Render free-tier sleep. Events already have a draft design in
-- agent_events_migration.sql (staging-only) — this file covers memory,
-- tasks and audit entries.
--
-- Access model (mirrors the billing pattern): tables are RLS deny-all; the
-- server reads/writes through SECURITY DEFINER RPCs gated by
-- billing_secret_ok(CREDIT_FULFILL_SECRET). No service-role key anywhere.
-- ============================================================================

begin;

create table if not exists public.agent_memory_items (
  id text primary key,
  scope text not null check (scope in ('shared', 'agent')),
  agent_id text,                       -- null for shared
  source text not null default 'unknown',
  content text not null,
  tags text[] not null default '{}',
  confidence numeric not null default 0.5,
  verified boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists agent_memory_scope_created_idx
  on public.agent_memory_items (scope, created_at desc);
create index if not exists agent_memory_agent_created_idx
  on public.agent_memory_items (agent_id, created_at desc);
alter table public.agent_memory_items enable row level security;
revoke all on public.agent_memory_items from public, anon, authenticated;

create table if not exists public.agent_task_records (
  id text primary key,
  title text not null,
  description text,
  status text not null default 'pending',
  priority text not null default 'normal',
  created_by text not null default 'system',
  assigned_to text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  result_summary text
);
create index if not exists agent_task_records_status_idx
  on public.agent_task_records (status, created_at desc);
alter table public.agent_task_records enable row level security;
revoke all on public.agent_task_records from public, anon, authenticated;

create table if not exists public.agent_audit_entries (
  id text primary key,
  action text not null,
  actor text not null,
  detail text,
  meta jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists agent_audit_entries_created_idx
  on public.agent_audit_entries (created_at desc);
alter table public.agent_audit_entries enable row level security;
revoke all on public.agent_audit_entries from public, anon, authenticated;

-- Append-only writers/readers, secret-gated by billing_secret_ok().
create or replace function public.agent_memory_append(
  p_id text, p_scope text, p_agent_id text, p_source text,
  p_content text, p_tags text[], p_confidence numeric, p_verified boolean, p_secret text
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.billing_secret_ok(p_secret) is not true then raise exception 'Not authorized'; end if;
  insert into public.agent_memory_items (id, scope, agent_id, source, content, tags, confidence, verified)
  values (p_id, p_scope, p_agent_id, p_source, p_content, coalesce(p_tags, '{}'), coalesce(p_confidence, 0.5), coalesce(p_verified, false))
  on conflict (id) do nothing;
end; $$;
revoke all on function public.agent_memory_append(text, text, text, text, text, text[], numeric, boolean, text) from public, anon, authenticated;
grant execute on function public.agent_memory_append(text, text, text, text, text, text[], numeric, boolean, text) to anon, authenticated;

create or replace function public.agent_memory_list(
  p_scope text, p_agent_id text, p_limit integer, p_secret text
) returns setof public.agent_memory_items language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.billing_secret_ok(p_secret) is not true then raise exception 'Not authorized'; end if;
  return query
    select * from public.agent_memory_items
    where (p_scope is null or scope = p_scope)
      and (p_agent_id is null or agent_id = p_agent_id)
    order by created_at desc
    limit greatest(1, least(coalesce(p_limit, 50), 500));
end; $$;
revoke all on function public.agent_memory_list(text, text, integer, text) from public, anon, authenticated;
grant execute on function public.agent_memory_list(text, text, integer, text) to anon, authenticated;

create or replace function public.agent_task_upsert(
  p_id text, p_title text, p_description text, p_status text, p_priority text,
  p_created_by text, p_assigned_to text, p_result_summary text, p_secret text
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.billing_secret_ok(p_secret) is not true then raise exception 'Not authorized'; end if;
  insert into public.agent_task_records (id, title, description, status, priority, created_by, assigned_to, result_summary)
  values (p_id, p_title, p_description, p_status, p_priority, p_created_by, p_assigned_to, p_result_summary)
  on conflict (id) do update set
    title = excluded.title, description = excluded.description, status = excluded.status,
    priority = excluded.priority, assigned_to = excluded.assigned_to,
    result_summary = excluded.result_summary, updated_at = now(),
    completed_at = case when excluded.status in ('completed', 'failed') then now() else public.agent_task_records.completed_at end;
end; $$;
revoke all on function public.agent_task_upsert(text, text, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.agent_task_upsert(text, text, text, text, text, text, text, text, text) to anon, authenticated;

create or replace function public.agent_audit_append(
  p_id text, p_action text, p_actor text, p_detail text, p_meta jsonb, p_secret text
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.billing_secret_ok(p_secret) is not true then raise exception 'Not authorized'; end if;
  insert into public.agent_audit_entries (id, action, actor, detail, meta)
  values (p_id, p_action, p_actor, p_detail, coalesce(p_meta, '{}'::jsonb))
  on conflict (id) do nothing;
end; $$;
revoke all on function public.agent_audit_append(text, text, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.agent_audit_append(text, text, text, text, jsonb, text) to anon, authenticated;

create or replace function public.agent_task_list(
  p_status text, p_limit integer, p_secret text
) returns setof public.agent_task_records language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.billing_secret_ok(p_secret) is not true then raise exception 'Not authorized'; end if;
  return query
    select * from public.agent_task_records
    where (p_status is null or status = p_status)
    order by created_at desc
    limit greatest(1, least(coalesce(p_limit, 50), 500));
end; $$;
revoke all on function public.agent_task_list(text, integer, text) from public, anon, authenticated;
grant execute on function public.agent_task_list(text, integer, text) to anon, authenticated;

create or replace function public.agent_audit_list(
  p_limit integer, p_secret text
) returns setof public.agent_audit_entries language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.billing_secret_ok(p_secret) is not true then raise exception 'Not authorized'; end if;
  return query
    select * from public.agent_audit_entries
    order by created_at desc
    limit greatest(1, least(coalesce(p_limit, 50), 500));
end; $$;
revoke all on function public.agent_audit_list(integer, text) from public, anon, authenticated;
grant execute on function public.agent_audit_list(integer, text) to anon, authenticated;

commit;
