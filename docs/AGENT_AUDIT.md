# Vertex Agent System Audit

## Agents (9 declared)
| ID | Name | Role | Job | Schedule | Permissions |
|---|---|---|---|---|---|
| 001 | Operator | ops, money, health | Hourly report | Hourly | read |
| 002 | Intel | strategy, research | Daily brief | Daily 06:00 UTC | read, brief |
| 003 | Warden | provider fallback | Provider fallback | On demand | switch_provider |
| 004 | Watchman | intrusion watch | Intrusion watch | Continuous | kick, ban |
| q2 | Q2 Drafts | drafts only | Drafts | On demand | draft |
| q3 | Q3 Explainer | explain only | Explainer | On demand | explain |
| p1 | P1 Digest | digest only | Digest | On demand | digest |
| opencode | OpenCode | relay | Relay | On demand | relay |
| support | Support | tickets | Tickets | On demand | tickets |

## Current implementation status
- **Declared roles:** `server/agents.js` (single source of truth) — all 9 agents carry a category, charter, schedule and permissions.
- **Tool registry:** `server/agentTools.js` — controlled tools per agent, permission-checked. No shell/SQL/payment/deploy.
- **Connector:** `server/agentConnector.js` — `connectAllAgents()` registers all 9 agents (4 main + 5 sub-agents) with their declared tool sets; called on backend startup (`server.js`).
- **Engine:** `server/agentEngine.js` — shared/individual memory, task queue, delegation (audited with task id), verification, permission guardian, audit log, performance metrics, local persistence (optional).
- **Scheduler:** `server/agentScheduler.js` — real timers started on backend startup: 001 hourly, 002 daily (first run after 5 min), 004 every 30 min; 003 and the 5 sub-agents are on-demand. Individual schedules can be paused/resumed; manual runs exist for all 9. **P4 reliability (done):** bounded retries with exponential backoff, per-job timeout, duplicate-run guard, failure records (last 50), per-agent `working/idle/waiting/failed/offline` states, restart-recovery event to Operator. Pause state persists only under the dev opt-in local file (`AGENT_EVENTS_PERSIST=local`, `pausePersisted` reflects it); production database persistence is still pending approval.
- **Growth funnel (P2, Intel):** `GET /api/admin/growth/funnel` + `server/growthFunnel.js` join link clicks (per platform), registrations, first/returning scans, purchases and pending/failed payments from existing admin RPCs; every source fails soft to null + warnings. Rendered on the Command Growth page with conversions and biggest drop-off. No invented numbers.
- **Events:** `server/agentEvents.js` — in-memory ring buffer (300), optional local JSON. No production persistence.
- **Model provider:** `server/modelProvider.js` — Ollama local → Groq/Gemini/Anthropic → NoTrack.
- **Routes:** `server/agentsRoutes.js` — roles, jobs, events, engine status/tasks/audit/memory/perf, delegation, scheduler start/stop, per-agent start/stop/pause/resume/run. All owner-only (`requireUser` + `ADMIN_EMAIL`).
- **Command UI:** `command/pages/workforce.html` is the Agent Command Centre: Central Brain + 9 agent map where solid lines are only live connector registrations and dashed arrows are only recorded delegations, plus inspector (job, tools, performance, memory, tasks, events), delegation form, alerts and controls. `brain.html` and `tasks.html` consume the same backend APIs.
- **Command proxy:** `server/command.js` signs every proxied call with `COMMAND_PROXY_SECRET` (`X-Vertex-Command`); backend verifies it via `server/commandProof.js` in addition to the owner login.

## Gaps identified
1. **Agent events, memory, task queue and audit log are in-memory only** — reset on deploy. Persistence requires a Supabase migration (not applied).
2. **Manual runs for 5 sub-agents call a read-only status tool**; their deeper role-specific tools (drafting, inbox digest, etc.) are declared but not wired to real data yet.
3. **Some sub-agent role tools (drafting, inbox digest, relay) are not yet wired to live data**; 001/002/004 tools now read live engine, watcher and growth state (the placeholder `money_summary` tool was removed).
4. **Schedules do not fire while a free Render instance is asleep**; timers run only while the process is awake.
5. **Command UI shows empty states** when the backend is down (measured, not fake).
6. **Automated checks:** `agent-engine-check.js`, `agent-scheduler-check.js`, `agent-connector-check.js`, `delegation-e2e-check.js`, `agents-jobs-check.js`, `command-pages-check.js`, `command-browser-check.js` (mock backend drives the Command UI, topology edges and controls), plus `growth-funnel-check.js` (funnel math + honest-null behaviour) and `scheduler-reliability-check.js` (retries, timeout, duplicate guard, pause/resume, restart recovery).

## Safety compliance
- No agent can deploy, run SQL, move funds, contact customers, or approve its own sensitive actions.
- `checkPermission` denies `deploy`, `sql`, `payment` always.
- Write actions (mark_paid, adjust_credits, kick, ban) require backend authorization.
- All tool executions are validated and logged.

## Recommended next steps
1. Apply `agent_events_migration.sql` on staging, then production (owner approval).
2. Wire sub-agent role-specific tools (drafting, explain, digest, relay, tickets) to real data with the same read-only/approval limits.
3. Add persistence for agent events/memory/tasks (Supabase) after owner approval.
4. Add a "Backups" section to Command (Phase 2).