-- Run once in Supabase: Dashboard -> SQL Editor -> New query -> paste -> Run.
--
-- Adds acquisition-source tracking for the /from/:platform links that go in
-- TikTok / Instagram / YouTube bios. Nothing here exposes a table to the
-- browser directly: all writes and admin reads go through SECURITY DEFINER
-- functions, matching the pattern in link_clicks.sql.

-- 1. Every hit on a tracked bio link (anyone, signed in or not).
create table if not exists public.source_visits (
  id uuid primary key default gen_random_uuid(),
  platform text not null check (platform in ('tiktok','instagram','youtube','facebook')),
  created_at timestamptz not null default now()
);
alter table public.source_visits enable row level security;
-- No policies on purpose. Access is only through the functions below.

create or replace function public.log_source_visit(p_platform text)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if p_platform in ('tiktok','instagram','youtube','facebook') then
    insert into public.source_visits (platform) values (p_platform);
  end if;
end;
$$;
revoke all on function public.log_source_visit(text) from public;
grant execute on function public.log_source_visit(text) to anon, authenticated;

create or replace function public.admin_source_visit_summary()
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_result jsonb;
begin
  if auth.jwt() ->> 'email' is distinct from (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;
  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_result
  from (
    select platform, count(*) as total,
           count(*) filter (where created_at > now() - interval '24 hours') as last_24h
    from public.source_visits group by platform order by total desc
  ) t;
  return v_result;
end;
$$;
revoke all on function public.admin_source_visit_summary() from public;
grant execute on function public.admin_source_visit_summary() to authenticated;

-- 2. Where each signed-up account actually came from. First source wins.
create table if not exists public.user_sources (
  user_id uuid primary key references auth.users(id) on delete cascade,
  source text not null check (source in ('tiktok','instagram','youtube','facebook','direct')),
  created_at timestamptz not null default now()
);
alter table public.user_sources enable row level security;
-- No policies on purpose. The browser can only call set_my_source().

-- Called by /api/source after login, with the user's own access token.
create or replace function public.set_my_source(p_source text)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Not logged in'; end if;
  if p_source in ('tiktok','instagram','youtube','facebook','direct') then
    insert into public.user_sources (user_id, source) values (auth.uid(), p_source)
    on conflict (user_id) do nothing;
  end if;
end;
$$;
revoke all on function public.set_my_source(text) from public;
grant execute on function public.set_my_source(text) to authenticated;

-- Admin read; no secret needed, re-checks the admin email from JWT.
create or replace function public.admin_user_sources()
returns setof jsonb
language plpgsql security definer set search_path = public
as $$
begin
  if auth.jwt() ->> 'email' is distinct from (select admin_email from public.agent_config where id = 1) then
    raise exception 'Not authorized';
  end if;
  return query
    select to_jsonb(t) from (
      select user_id::text as user_id, source, created_at from public.user_sources
    ) t;
end;
$$;
revoke all on function public.admin_user_sources() from public;
grant execute on function public.admin_user_sources() to authenticated;
