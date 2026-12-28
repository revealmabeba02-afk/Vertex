# Vertex Secret Inventory (values redacted)

## Supabase
- **SUPABASE_URL** — Render env + local .env. Used by server for auth/data. Breaks: all account features.
- **SUPABASE_ANON_KEY** — Render env + local .env. Used by server + browser (config.js). Breaks: signup/login/scanning.
- **SUPABASE_SERVICE_ROLE_KEY** — not configured (not needed; server uses anon key + RPCs).

## Admin access
- **ADMIN_EMAIL** — Render env (default revealmabeba02@gmail.com). Used by server for admin authorization.
- **ADMIN_PIN / ADMIN_PIN_BACKUP** — Render env. Used by main /admin gate.
- **ADMIN_ENTRY_KEY** — Render env. Used by hidden entry door.

## Payments
- **CREDIT_FULFILL_SECRET** — Render env. Used by mark-paid and credit fulfillment. Breaks: all credit issuance.
- **SUPPORT_FULFILL_SECRET** — not set. Used by support Q2 drafts.
- **PAYPAL_ME_HANDLE** — Render env (JThanos). Used by PayPal links.
- **PAYPAL_CHECKOUT_QUICK/STARTER/TRADER/PRO** — not set (code defaults used).

## AI / Vision
- **FXSYNAPSE_API_KEY** — Render env (57 chars). Used by scan + market data. Breaks: scanning.
- **GROQ_API_KEY, GEMINI_API_KEY, ANTHROPIC_API_KEY, OPENCODE_GO_API_KEY** — Render env. Used by AI providers.
- **NOTRACK_API_KEY** — Render env. Used by NoTrack provider.

## Agents / Ops
- **RENDER_API_KEY** — Render env. Used by ops agent auto-upgrade.
- **AGENT_MONEY_SECRET** — Render env. Used by agent_money() RPC.
- **CRON_SECRET** — Render env. Used by scheduled jobs.
- **OPENCODE_BRIDGE_SECRET** — Render env + local .env. Used by Vertex↔OpenCode bridge.

## Email / Notifications
- **GMAIL_USER, GMAIL_APP_PASSWORD** — Render env. Used by notify.
- **RESEND_API_KEY** — Render env. Used by notify.
- **NTFY_TOKEN, NTFY_TOPIC** — Render env. Used by ops alerts.

## Other
- **FOREXNEWS_API_KEY, METAAPI_TOKEN, YOUTUBE_*** — Render env. Used by news/market features.
- **CORS_ORIGIN, PUBLIC_BASE_URL** — not set (defaults used).

## Rotation steps (general)
1. Generate new value.
2. Update Render env var.
3. Update local .env if needed.
4. Redeploy.
5. Verify /api/health and admin access.
6. Revoke old value.

## Rollback
- Revert env var to previous value and redeploy.
- Keep backup of .env before changes.