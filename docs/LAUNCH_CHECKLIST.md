# Vertex Grand Launch Checklist

## Live now
- Commit `f948702` deployed; admin entry link verified.
- Agents enabled: HOURLY_DIGEST, AGENT_SELF_TEST, DAILY_AGENT_ENABLED, DAILY_REACH_ENABLED = true.
- OPENCODE_BRIDGE_SECRET set on Render + local .env.
- Admin link: https://vertex-9s4c.onrender.com/kings-door-7f3c9a2e5b (enter PIN, then sign in with Supabase).

## Remaining
### Owner actions (need your approval or login)
- [ ] Verify admin Overview cards with real data.
- [ ] End-to-end payment test: scan → buy → pending → admin Mark as Paid → credits.
- [ ] Rotate `agent_config.money_secret` + any exposed secrets (deploy window).
- [ ] Enable Supabase backups/PITR or schedule exports.
- [ ] Log into Supabase CLI and test `agent_events_migration.sql` on staging.
- [ ] Add login-events table for true daily login counts.
- [ ] Decide Vertex Command hosting (`/command` currently 302s).
- [ ] Grant GitHub `workflow` scope and commit `.github/workflows/vertex-cloud-agent.yml`.
- [ ] Set `SUPPORT_FULFILL_SECRET` if Q2 support drafts are wanted.

### Safe code done
- [x] Trust-signal footers (privacy, terms, support) on landing + pay.
- [x] Mobile tap targets (chips, nav, auth links).
- [x] Payment reassurance copy on /pay.
- [x] First-run scan tip on /app.
- [x] Friendly default error text on /app.
- [x] Cleanup: archived stale docs, removed duplicate pages/pay.html.
- [x] Agents enabled + bridge secret configured.

### Optional polish
- [ ] Mobile UX audit (390px) — tap targets done, layout check pending.
- [ ] Empty/error states — default text added; deeper copy pending.
- [ ] Performance — image compression skipped (sharp/libpng issue); consider manual optimize.
- [ ] First-run guidance — tip added; could expand to empty-state card.

## How agents reach me
Run on the PC where OpenCode is running:
```
node scripts/opencode-bridge.js
```
Agents escalate through the admin chat; the bridge forwards to OpenCode and posts replies back.
