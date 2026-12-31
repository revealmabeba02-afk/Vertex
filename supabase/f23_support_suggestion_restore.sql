-- ============================================================================
-- Vertex F-23 — restore AI support-suggestion saving (corrects F-21 sweep)
-- ============================================================================
-- F-21 revoked execute on every overload of system_set_ai_reply from
-- public/anon/authenticated. That function is the server's suggestion-only
-- write path: the Vertex server calls it with the anon key after AI triage,
-- and the function itself enforces support_secret_ok(p_secret) before any
-- write. Revoking execute therefore silently broke suggestion saving
-- (errors are caught server-side) while adding no security the in-function
-- secret check does not already provide.
--
-- This migration re-grants EXECUTE only. The secret gate inside the
-- function is unchanged: without SUPPORT_FULFILL_SECRET matching
-- support_config.support_secret, every call raises 'Not authorized'.
-- It writes only ai_suggestion (private draft), never reply/status.
--
-- Apply on staging first, then production in the same window as the code
-- deploy that carries this file. Idempotent.
-- ============================================================================

grant execute on function public.system_set_ai_reply(uuid, text, text, text)
  to anon, authenticated;
