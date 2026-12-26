# Vertex Agent System Audit

## Agents (9 declared)
| ID | Name | Role | Job | Schedule | Permissions |
|---|---|---|---|---|---|
| 001 | Operator | ops, money, health | Hourly report | Hourly | read |
| 002 | Strategist | strategy, research | Daily brief | Daily 06:00 UTC | read, brief |
| 003 | Warden | provider fallback | Provider fallback | On demand | switch_provider |
| 004 | Watchman | intrusion watch | Intrusion watch | Continuous | kick, ban |
| q2 | Q2 Drafts | drafts only | Drafts | On demand | draft |
| q3 | Q3 Explainer | explain only | Explainer | On demand | explain |
| p1 | P1 Digest | digest only | Digest | On demand | digest |
| opencode | OpenCode | relay | Relay | On demand | relay |
| support | Support | tickets | Tickets | On demand | tickets |

## Current implementation status
- **Declared roles:** `server/agents.js` (single source of truth).
- **Tool registry:** `server/agentTools.js` — controlled tools per agent, permission-checked. No shell/SQL/payment/deploy.
- **Connector:** `server/agentConnector.js` — connects only 001-004. q2, q3, p1, opencode, support are NOT connected.
- **Engine:** `server/agentEngine.js` — shared/individual memory, task queue, delegation, verification, permission guardian, audit log, performance metrics, local persistence (optional).
- **Scheduler:** `server/agentScheduler.js` — runs 001 hourly, 002 daily, 004 every 30min, 003 on-demand. Uses Ollama for AI analysis. Only 4 main agents scheduled.
- **Events:** `server/agentEvents.js` — in-memory ring buffer (300), optional local JSON. No production persistence.
- **Model provider:** `server/modelProvider.js` — Ollama local → Groq/Gemini/Anthropic → NoTrack.
- **Routes:** `server/agentsRoutes.js` — exposes roles, jobs, events, tools, engine status.
- **Command UI:** `command/pages/workforce.html`, `brain.html`, `tasks.html` — consume backend APIs.

## Gaps identified
1. **5 sub-agents (q2, q3, p1, opencode, support) are declared but not connected or scheduled.** They have tools in the registry but no runtime connection, no scheduler, no memory initialization.
2. **Agent events are in-memory only** — reset on deploy. Production persistence requires Supabase migration (not applied).
3. **Delegation (`delegateTask`) exists but is not invoked** in scheduler or routes — agents don't hand off tasks automatically.
4. **Agent memory is in-memory only** — resets on deploy (optional local file, not production).
5. **Task queue and audit log are in-memory** — not persisted.
6. **Command UI shows agent data** but depends on backend returning real data; if backend is down, shows empty states.
7. **No automated tests** for agent start/recover/report beyond `agent-engine-check.js` and `agent-scheduler-check.js`.

## Safety compliance
- No agent can deploy, run SQL, move funds, contact customers, or approve its own sensitive actions.
- `checkPermission` denies `deploy`, `sql`, `payment` always.
- Write actions (mark_paid, adjust_credits, kick, ban) require backend authorization.
- All tool executions are validated and logged.

## Recommended next steps
1. Connect q2, q3, p1, opencode, support in `agentConnector.connectAllAgents()` (or a separate `connectSubAgents()`).
2. Add on-demand task handlers for sub-agents (draft, explain, digest, relay, tickets).
3. Apply `agent_events_migration.sql` on staging, then production (owner approval).
4. Add delegation calls in scheduler (e.g., 002 delegates research to q3).
5. Add automated tests for agent start/recover/report.
6. Add a "Backups" section to Command (Phase 2).