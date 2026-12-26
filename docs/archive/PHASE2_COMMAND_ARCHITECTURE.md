# Phase 2 — Vertex Command (Separate Admin Website)

## Overview
A completely separate private Admin website for Vertex. NOT part of the customer-facing Vertex website. Runs as a separate Express app on a different port/path, with its own authentication, its own UI, and its own routing. Reuses the existing Vertex backend APIs (read-only where possible).

---

## 1. Architecture

### High-level design
```
┌─────────────────────────────────────────────────────────────┐
│                    VERTEX COMMAND (Admin)                     │
│  Separate Express app (server/command.js) on port 3001       │
│  ┌───────────────────────────────────────────────────────┐   │
│  │  Static files: command/pages/*.html, command/public/* │   │
│  │  Auth: Owner-only (ADMIN_EMAIL + ADMIN_PIN + entry key)│   │
│  │  API proxy: /api/* → Vertex backend (read-only)       │   │
│  └───────────────────────────────────────────────────────┘   │
└──────────────────────┬──────────────────────────────────────┘
                       │ (read-only HTTP calls)
┌──────────────────────▼──────────────────────────────────────┐
│                    VERTEX BACKEND (Existing)                  │
│  server/server.js on port 3000                               │
│  ┌───────────────────────────────────────────────────────┐   │
│  │  /api/admin/* (gated by requireUser + ADMIN_EMAIL)    │   │
│  │  /api/health, /api/watch/feed, /api/credits/*         │   │
│  │  /api/admin/agent-roles, /api/admin/agent-jobs, etc.   │   │
│  └───────────────────────────────────────────────────────┘   │
└──────────────────────┬──────────────────────────────────────┘
                       │
┌──────────────────────▼──────────────────────────────────────┐
│                    SUPABASE (Production DB)                  │
│  Project: xeqxxyamqyocjjgbgjaj (Vertex)                    │
│  Read-only queries only from Command website                 │
└─────────────────────────────────────────────────────────────┘
```

### Key principles
- **Separate process:** Vertex Command runs as a separate Node.js process (port 3001) or as a separate route prefix on the same server. For simplicity and isolation, we recommend a separate process with its own `server/command.js`.
- **No shared static files:** Command has its own `pages/`, `public/`, `styles/` directories.
- **No customer-facing routes:** Command never serves customer pages (landing, signup, app, etc.).
- **Read-only by default:** All data displayed is read-only. Write actions (kick, ban, mark-paid) require explicit owner confirmation and go through the existing backend APIs.
- **No production DB writes from Command:** Command never writes directly to Supabase. All writes go through the existing Vertex backend APIs which have their own auth gates.

---

## 2. Proposed Folder Structure

```
Vertex-Reconcile/
├── server/
│   ├── server.js          (existing — Vertex backend, untouched)
│   ├── command.js         (NEW — Vertex Command server)
│   ├── commandAuth.js     (NEW — owner-only auth middleware)
│   └── ... (existing modules reused)
├── command/               (NEW — Command website root)
│   ├── pages/
│   │   ├── login.html     (owner login)
│   │   ├── index.html     (command overview / dashboard)
│   │   ├── workforce.html (AI Workforce)
│   │   ├── brain.html     (Central Brain)
│   │   ├── tasks.html     (Task Centre)
│   │   ├── finance.html   (Finance Guardian)
│   │   ├── growth.html    (Growth Intelligence)
│   │   ├── health.html    (Product Health)
│   │   ├── security.html  (Security Centre)
│   │   ├── approvals.html (Approvals)
│   │   ├── audit.html     (Audit Trail)
│   │   ├── customers.html (Customers)
│   │   └── settings.html  (System Settings)
│   ├── public/
│   │   ├── command.js     (main controller)
│   │   ├── command.css    (styles)
│   │   └── charts.js      (chart rendering)
│   └── assets/
│       └── (icons, fonts)
├── pages/                 (existing — customer-facing, untouched)
├── public/                (existing — customer-facing, untouched)
└── ...
```

---

## 3. Security Design

### Authentication (owner-only)
1. **Entry key:** `ADMIN_ENTRY_KEY` env var (same as existing Vertex). Command website requires this key in the URL path to set an entry cookie.
2. **PIN:** `ADMIN_PIN` env var. After entry, owner must enter PIN (12-hour session).
3. **Supabase auth:** `requireUser` + `ADMIN_EMAIL` check on all `/api/admin/*` calls. Only the owner's email is authorized.
4. **Separate session:** Command uses its own cookie name (`vx_command_pin`) to avoid conflicts with the customer-facing admin.

### Authorization layers
```
Layer 1: Entry key (URL path) → sets entry cookie (7-day)
Layer 2: PIN verification → sets PIN cookie (12-hour)
Layer 3: Supabase auth → validates Bearer token against ADMIN_EMAIL
Layer 4: Backend API gates → every /api/admin/* route checks requireUser + ADMIN_EMAIL
```

### Detailed authentication flow

**Step 1 — Entry key (hidden door)**
- The Command website is served at `/:entryKey` where `entryKey` must equal `ADMIN_ENTRY_KEY` (constant-time comparison via `crypto.timingSafeEqual`).
- On match: sets `vx_command_entry` cookie (HttpOnly, SameSite=Lax, Secure on HTTPS, Max-Age=7 days).
- On mismatch: returns 404 (identical to non-existent page — no information leakage).
- Without `ADMIN_ENTRY_KEY` configured: entry disabled, `/admin` and `/command` return 404.

**Step 2 — PIN verification**
- After entry cookie is set, owner navigates to `/command` and enters PIN.
- PIN is verified via `pinMatches()` (HMAC-SHA256 with `ADMIN_PIN` as key, constant-time comparison).
- On success: sets `vx_command_pin` cookie (HttpOnly, SameSite=Strict, Secure on HTTPS, Max-Age=12 hours).
- On failure: 403 with generic error (no PIN hint). Rate-limited: 5 attempts per 15 minutes per IP.
- `ADMIN_PIN_BACKUP` is checked as fallback (for PIN rotation scenarios).

**Step 3 — Supabase authentication**
- Command frontend sends `Authorization: Bearer <supabase_access_token>` on every API call.
- Backend validates token via `fetch(SUPABASE_URL/auth/v1/user)` with `apikey: SUPABASE_ANON_KEY`.
- If token is invalid/expired: 401 (no retry, no redirect).
- If user email !== `ADMIN_EMAIL`: 403 (no information about why).

**Step 4 — Backend authorization**
- Every `/api/admin/*` route calls `requireUser` (validates Supabase token) then checks `(req.user.email) === ADMIN_EMAIL`.
- Non-admin users receive 403 with generic "Not authorized." message.
- No endpoint returns different error messages for different failure types (prevents enumeration).

### Secure cookie settings
| Cookie | HttpOnly | SameSite | Secure | Max-Age | Path |
|---|---|---|---|---|---|
| `vx_command_entry` | Yes | Lax | Yes (HTTPS) | 7 days | / |
| `vx_command_pin` | Yes | Strict | Yes (HTTPS) | 12 hours | /command |

### Session expiry
- Entry cookie: 7 days (long-lived, low risk — only grants access to the PIN screen).
- PIN cookie: 12 hours (short-lived, requires re-entry after expiry).
- Supabase token: managed by Supabase (default 1 hour, auto-refresh).
- No "remember me" — sessions always expire.

### CSRF protection
- All state-changing requests (POST/PUT/DELETE) require:
  1. Valid `vx_command_pin` cookie (SameSite=Strict prevents cross-site submission).
  2. Valid Supabase Bearer token in Authorization header (not a cookie — immune to CSRF).
  3. `X-Requested-With: XMLHttpRequest` header (additional CSRF mitigation).
- GET requests are read-only and do not modify state.

### Rate limiting
- PIN verification: 5 attempts per 15 minutes per IP (existing `adminPinLimiter`).
- API calls: 60 requests per minute per authenticated user (existing `requireUser` + rate limiter).
- Intrusion detection: 3+ failed auth attempts from same IP triggers auto-kick (existing `AUTO_KICK_THRESHOLD`).

---

### How Command connects to existing backend APIs

**Architecture:** Command runs as a separate Express app (port 3001) that acts as a **reverse proxy** for read-only API calls. It does NOT duplicate business logic.

```
Browser (Command UI) → Command server (port 3001) → Vertex backend (port 3000) → Supabase
```

**Proxy rules:**
1. Command server receives the request from the browser.
2. Command server validates its own auth (entry key + PIN cookie).
3. Command server forwards the request to Vertex backend with the original Supabase Bearer token.
4. Vertex backend validates the token and ADMIN_EMAIL (existing gates).
5. Response is forwarded back to the browser.

**No endpoint bypass:** Command never calls Supabase directly. All data flows through Vertex backend's existing `/api/admin/*` routes, which enforce `requireUser + ADMIN_EMAIL`. Command cannot bypass these gates because it doesn't have direct DB access.

**Private endpoint protection:** Command only proxies a whitelist of approved endpoints:
- `GET /api/health`
- `GET /api/admin/*` (all existing admin routes)
- `POST /api/admin/intrusions/:id/kick` (requires PIN re-verification)
- `POST /api/admin/intrusions/auto-kick` (requires PIN re-verification)
- `POST /api/admin/orders/:id/mark-paid` (requires PIN re-verification)
- `POST /api/admin/credits/adjust` (requires PIN re-verification)

Command does NOT proxy:
- Customer-facing routes (`/api/analyze-image`, `/api/credits/order`, etc.)
- Webhook endpoints (`/api/webhooks/peach`)
- Public routes (`/api/status`, `/api/maintenance`)

---

### Finance Guardian — read-only with separate write actions

**Read-only by default:**
- Revenue summary (MTD, today, 7-day trend) — from `/api/admin/stats`, `/api/admin/analytics`.
- Credit balance overview — from `/api/admin/users`.
- Recent orders (pending/paid) — from `/api/admin/orders`.
- All displayed as read-only tables and charts.

**Write actions (separate, owner-approved):**
| Action | Endpoint | Requires | Audit |
|---|---|---|---|
| Mark order paid | `POST /api/admin/orders/:id/mark-paid` | ADMIN_EMAIL + ADMIN_PIN (re-verify) + confirmation dialog | `admin_audit_log` row |
| Adjust credits | `POST /api/admin/credits/adjust` | ADMIN_EMAIL + ADMIN_PIN (re-verify) + confirmation dialog | `admin_audit_log` row |
| Ban user | `POST /api/admin/users/ban` | ADMIN_EMAIL + ADMIN_PIN (re-verify) + confirmation dialog | `admin_audit_log` row |
| Kick intrusion | `POST /api/admin/intrusions/:id/kick` | ADMIN_EMAIL + ADMIN_PIN (re-verify) + confirmation dialog | `agentEvents` log |

**PIN re-verification flow:**
1. Owner clicks a write action button.
2. Modal dialog appears: "Confirm action: [description]. Enter PIN to proceed."
3. Owner enters PIN (verified server-side via `pinMatches`).
4. Action is executed only if PIN is correct.
5. Audit log entry is created with `actor_email`, `action`, `detail`, `created_at`.
6. Toast notification shows success/failure.

**No unauthorised spending, transfers, customer contact, deployments or production DB changes.** Command has no access to payment provider APIs, no email sending capability, no deployment hooks, and no direct DB connection.

---

### Real agent execution vs declared availability

**Agent status must reflect MEASURED execution, not just registration.**

| Field | Source | Meaning |
|---|---|---|
| `status` | Derived from `getAgentEvents()` | `running` (< 60s since last event), `done` (< 24h), `idle` (> 24h or no events) |
| `lastRun` | `ev.at` from agent events | Actual timestamp of last measured execution |
| `lastResult` | `ev.text` from agent events | Actual result text from last execution |
| `durationMs` | `ev.ms` from agent events | Measured duration (only set where actually measured) |
| `hasMeasuredActivity` | `ev !== undefined` | `true` only if a real event was logged |
| `nextRun` | `a.schedule` from `agents.js` | Declared schedule (NOT measured) |
| `source` | `"getAgentEvents(80)"` | Data source for the job board |

**Rules:**
- An agent CANNOT appear successful simply because an event was logged. The event must have `ok: true` to show as successful.
- An agent with `hasMeasuredActivity: false` shows as "No activity yet" — never as "running" or "done".
- `nextRun` is clearly labelled as a schedule description, not a measured timestamp.
- `lastMeasuredAt` is null when no events exist — the UI shows "Never" not a fake date.

**Persistent task/event storage (design only):**
- Proposed table: `public.agent_events` (see `docs/AGENT_EVENT_PERSISTENCE_DESIGN.md`).
- Requires migration approval — NOT implemented in Phase 2.
- Current implementation uses in-memory ring buffer (resets on restart).
- Local file persistence available via `AGENT_EVENTS_PERSIST=local` (development only).

---

### Missing backend APIs (gaps to fill, no fake data)

| Section | Required API | Exists? | Notes |
|---|---|---|---|
| Command Overview | `/api/health` | ✅ Yes | Returns ok, provider, accounts, credits, commit, uptimeSec, nodeVersion |
| Command Overview | `/api/admin/stats` | ✅ Yes | Admin stats |
| Command Overview | `/api/admin/analytics` | ✅ Yes | Analytics data |
| AI Workforce | `/api/admin/agent-roles` | ✅ Yes | Agent definitions |
| AI Workforce | `/api/admin/agent-jobs` | ✅ Yes | Job board with measured activity |
| AI Workforce | `/api/admin/agent-events` | ✅ Yes | Event history |
| Central Brain | `/api/brain` | ✅ Yes | Brain chat (agent selector) |
| Central Brain | `/api/brain/phone-test` | ✅ Yes | Test message |
| Task Centre | `/api/admin/agent-events` | ✅ Yes | Filtered by agent |
| Finance Guardian | `/api/admin/orders` | ✅ Yes | Order list |
| Finance Guardian | `/api/admin/buyers` | ✅ Yes | Buyer list |
| Finance Guardian | `/api/admin/users` | ✅ Yes | User list with balances |
| Finance Guardian | `/api/admin/stats` | ✅ Yes | Revenue stats |
| Growth Intelligence | `/api/growth/feed` | ✅ Yes | Growth agent feed |
| Growth Intelligence | `/api/watch/feed` | ✅ Yes | Watcher feed |
| Product Health | `/api/health` | ✅ Yes | Server health |
| Product Health | `/api/admin/health` | ✅ Yes | Admin health |
| Security Centre | `/api/admin/errors` | ✅ Yes | Error feed |
| Security Centre | `/api/admin/intrusions` | ✅ Yes | Intrusion feed |
| Security Centre | `/api/admin/users/ban` | ✅ Yes | Ban user |
| Approvals | `/api/admin/orders/:id/mark-paid` | ✅ Yes | Mark paid (requires PIN) |
| Approvals | `/api/admin/credits/adjust` | ✅ Yes | Adjust credits (requires PIN) |
| Audit Trail | `/api/admin/audit-log` | ✅ Yes | Audit log |
| Customers | `/api/admin/users` | ✅ Yes | User list |
| Customers | `/api/admin/broker-accounts` | ✅ Yes | Broker accounts |
| System Settings | `/api/admin/q2` | ✅ Yes | Q2 flag |
| System Settings | `/api/admin/q4` | ✅ Yes | Q4 config |
| System Settings | `/api/maintenance` | ✅ Yes | Maintenance mode |

**No missing APIs identified.** All 12 sections can be populated from existing backend endpoints. No fake data or invented statistics needed.

---

### Local testing plan (before any deployment)

| Test | Method | Expected result |
|---|---|---|
| Authentication — entry key | Navigate to `/:entryKey` with wrong key | 404 (no information leakage) |
| Authentication — entry key | Navigate with correct key | Sets entry cookie, redirects to `/command` |
| Authentication — PIN | Submit wrong PIN 6 times | 403 + rate limit (5/15min) |
| Authentication — PIN | Submit correct PIN | Sets PIN cookie, shows dashboard |
| Authentication — Supabase | Call API with invalid token | 401 |
| Authentication — Supabase | Call API with non-admin email | 403 |
| Authorization — admin routes | Call `/api/admin/*` without PIN cookie | 403 |
| Authorization — write actions | Call mark-paid without PIN re-verification | 403 |
| API isolation — Command proxy | Verify Command only proxies whitelisted endpoints | Non-whitelisted endpoints return 404 |
| API isolation — no direct DB | Verify Command has no Supabase client | No `SUPABASE_URL` usage in Command code |
| Mobile layout — 320px width | Resize browser to 320px | Bottom tab bar, collapsible sidebar, horizontal scroll tables |
| Mobile layout — touch targets | Tap all interactive elements | Minimum 44px touch targets |
| All 12 sections | Navigate to each section | Loads data from backend, no errors, no fake stats |
| Agent status | Check AI Workforce page | Shows real measured activity (or "No activity yet") |
| Intrusion feed | Trigger unauthorized request | Event appears in Security Centre |
| Error feed | Trigger server error | Error appears in Security Centre |

---

### No production changes during Phase 2
- **No production database changes:** Command is read-only. No migrations, no schema changes, no data writes.
- **No deployment:** Command runs locally only (port 3001). No Render changes.
- **No customer messages:** Command has no email/SMS/WhatsApp sending capability.
- **No paid API usage:** Command reuses existing backend APIs (no new FXSynapse/Anthropic calls).
- **No production settings changes:** All env vars remain unchanged.

---

### Unresolved risks
1. **Entry key exposure:** If `ADMIN_ENTRY_KEY` is leaked, attacker can reach the PIN screen. Mitigation: PIN is still required, rate-limited.
2. **PIN brute force:** 5 attempts per 15 minutes is reasonable but could be tightened. Mitigation: IP-based rate limiting + auto-kick after 3 intrusions.
3. **Session fixation:** Entry cookie is set before PIN verification. Mitigation: PIN cookie is separate and short-lived (12h).
4. **CSRF on state-changing routes:** Mitigated by SameSite=Strict + Authorization header (not cookie-based). Additional `X-Requested-With` header recommended.
5. **In-memory event loss:** Agent events reset on restart. Mitigation: local file persistence (dev only). Production persistence requires migration approval.
6. **No real-time updates:** Command polls backend APIs (no WebSocket). Acceptable for admin tool — 30s polling interval.
7. **Mobile chart rendering:** Charts may need simplification on small screens. Will test during implementation.
8. **Node version mismatch:** Local v26 vs Render v22. Not a code issue but should be documented.

---

**Waiting for owner review before proceeding with implementation.**

### Read-only financial monitoring
- All financial data (credits, orders, revenue) is displayed read-only.
- Mark-paid, adjust-credits, and ban actions require explicit confirmation dialog + PIN re-verification.
- No direct Supabase writes from Command — all writes go through existing backend APIs.

### No unauthorized actions
- Command cannot spend money, move funds, contact customers, deploy, or modify production DB.
- All write actions are gated by the existing backend's admin routes (which require ADMIN_EMAIL + ADMIN_PIN).
- Command has no access to payment provider APIs (FXSynapse, PayPal, etc.) directly.

---

## 4. Visual Design

### Color palette
| Token | Value | Usage |
|---|---|---|
| `--cmd-bg` | `#0A0E17` | Page background (deep navy) |
| `--cmd-surface` | `#111827` | Card/panel background (graphite) |
| `--cmd-surface-2` | `#1A2235` | Elevated surfaces |
| `--cmd-border` | `#1E293B` | Borders, dividers |
| `--cmd-text` | `#E2E8F0` | Primary text |
| `--cmd-text-muted` | `#94A3B8` | Secondary text |
| `--cmd-accent` | `#3B82F6` | Electric blue — primary accent |
| `--cmd-accent-2` | `#06B6D4` | Cyan — secondary accent |
| `--cmd-accent-3` | `#8B5CF6` | Violet — tertiary accent |
| `--cmd-success` | `#10B981` | Success states |
| `--cmd-warning` | `#F59E0B` | Warning states |
| `--cmd-danger` | `#EF4444` | Error/danger states |
| `--cmd-glow` | `rgba(59, 130, 246, 0.15)` | Subtle glow effects |

### Typography
- **Headings:** Inter Tight (700-800 weight) — clean, modern, authoritative.
- **Body:** Inter (400-500 weight) — readable, professional.
- **Data/Monospace:** IBM Plex Mono (400-500) — for numbers, IDs, timestamps, code.
- **Base size:** 14px (desktop), 13px (mobile).

### Layout principles
- **Desktop:** Sidebar navigation (240px) + main content area. Top bar with status indicators.
- **Mobile:** Bottom tab bar (5 tabs) + hamburger menu for overflow. Collapsible sidebar.
- **Grid:** 12-column grid, 24px gutters.
- **Cards:** Rounded corners (12px), subtle border, no heavy shadows.
- **Charts:** Clean line/bar charts with accent colors. No 3D or decorative charts.
- **Tables:** Striped rows, sticky headers, horizontal scroll on mobile.

### Component library
- Status indicators (green/yellow/red dots with labels)
- Metric cards (value + label + trend arrow)
- Data tables (sortable, filterable, paginated)
- Agent status cards (avatar, name, status, last activity)
- Alert banners (info/warning/error)
- Confirmation dialogs (for write actions)
- Toast notifications (success/error/info)

---

## 5. Section Designs

### 5.1 Command Overview (Dashboard)
```
┌─────────────────────────────────────────────────────────────┐
│ [Vertex Command]                    [001 Operator] [Status]  │
├──────────┬──────────────────────────────────────────────────┤
│          │  ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌────────┐ │
│  Nav     │  │ Scans   │ │ Revenue │ │ Users   │ │ Agents │ │
│          │  │  today  │ │  MTD    │ │ active  │ │ online │ │
│  • Overv │  └─────────┘ └─────────┘ └─────────┘ └────────┘ │
│  • AI WF │                                                   │
│  • Brain │  ┌──────────────────────┐ ┌──────────────────┐   │
│  • Tasks │  │ Scan Volume (7d)     │ │ Agent Activity   │   │
│  • Finance│  │ [line chart]         │ │ [bar chart]      │   │
│  • Growth│  └──────────────────────┘ └──────────────────┘   │
│  • Health│                                                   │
│  • Security│ ┌────────────────────────────────────────────┐  │
│  • Approv│  │ Recent Alerts                              │  │
│  • Audit │  │ [alert list]                               │  │
│  • Cust. │  └────────────────────────────────────────────┘  │
│  • Settings│                                                 │
└──────────┴──────────────────────────────────────────────────┘
```

### 5.2 AI Workforce
- Grid of 4 agent cards (001-004) with status, last activity, permissions.
- Each card expandable to show recent events from `getAgentEvents()`.
- Status indicator: green (active in last 24h), yellow (idle), red (error in last 24h).
- No fake activity — only real events from the ring buffer.

### 5.3 Central Brain
- Chat interface with agent selector (001, 002, 003, 004, Follower).
- Message history from `getAgentEvents()`.
- Input box for owner questions.
- Read-only — no automated actions.

### 5.4 Task Centre
- List of tasks from agent events (filtered by agent).
- Status: completed, failed, pending.
- No task creation from this panel (read-only).

### 5.5 Finance Guardian
- Revenue summary (MTD, today, 7-day trend).
- Credit balance overview.
- Recent orders (pending/paid).
- Read-only — mark-paid requires confirmation dialog.

### 5.6 Growth Intelligence
- 002 Intel briefs (latest, history).
- Market watcher alerts (from watcher feed).
- Growth agent feed.

### 5.7 Product Health
- Server health (`/api/health`).
- Provider status (FXSynapse, Anthropic, Gemini, Groq).
- Scan success rate, error rate.
- Watcher status.

### 5.8 Security Centre
- Intrusion feed (from `/api/admin/intrusions`).
- Error feed (from `/api/admin/errors`).
- Banned users list.
- Auto-kick toggle.

### 5.9 Approvals
- Pending orders (from `/api/admin/orders`).
- Mark-paid action (requires PIN + confirmation).
- Credit adjustments (requires PIN + confirmation).

### 5.10 Audit Trail
- Admin audit log (from `/api/admin/audit-log`).
- Filterable by action, date, actor.

### 5.11 Customers
- User list (from `/api/admin/users`).
- Credit balances, scan counts.
- Read-only display.

### 5.12 System Settings
- Environment variable status (configured/not configured, no values shown).
- Feature flags (Q2, Q3, maintenance mode).
- Agent configuration (read-only).

---

## 6. Reusable Components from Existing Vertex

| Component | Location | Reusable? |
|---|---|---|
| Admin auth (requireUser + ADMIN_EMAIL) | `server/server.js` | ✅ Yes — same middleware |
| Admin PIN verification | `server/server.js` (lines 1200-1230) | ✅ Yes — reuse logic |
| Agent definitions | `server/agents.js` | ✅ Yes — import directly |
| Agent events | `server/agentEvents.js` | ✅ Yes — import directly |
| Error feed | `server/errorFeed.js` | ✅ Yes — import directly |
| Intrusions | `server/intrusions.js` | ✅ Yes — import directly |
| Admin API routes | `server/agentsRoutes.js` | ✅ Yes — mount on Command server |
| Watcher | `server/watch.js` | ✅ Yes — import directly |
| Growth agent | `server/growth.js` | ✅ Yes — import directly |
| Ops agent | `server/opsAgent.js` | ✅ Yes — import directly |
| Admin HTML/CSS | `pages/admin.html`, `public/admin-command.css` | ❌ No — separate design |
| Customer-facing pages | `pages/*.html` | ❌ No — separate site |

---

## 7. Implementation Plan (After Approval)

### Phase 2.1 — Scaffold
1. Create `server/command.js` (separate Express app, port 3001).
2. Create `command/` directory with pages and assets.
3. Implement owner-only auth (reuse existing PIN + entry key logic).
4. Mount existing admin API routes (read-only proxy).

### Phase 2.2 — Core pages
1. Command Overview (dashboard with metric cards + charts).
2. AI Workforce (agent status cards).
3. Central Brain (chat interface).
4. Task Centre (event list).

### Phase 2.3 — Data pages
1. Finance Guardian.
2. Growth Intelligence.
3. Product Health.
4. Security Centre.

### Phase 2.4 — Admin pages
1. Approvals.
2. Audit Trail.
3. Customers.
4. System Settings.

### Phase 2.5 — Polish
1. Mobile responsive layout.
2. Dark/light theme toggle.
3. Accessibility (keyboard nav, screen reader).
4. Performance optimization.

---

## 8. What NOT to do
- Do NOT modify the customer-facing Vertex website.
- Do NOT create new agents (reuse existing 4).
- Do NOT invent fake data or statistics.
- Do NOT expose customer PII in the Command UI beyond what admin already sees.
- Do NOT add payment processing or money movement to Command.
- Do NOT deploy or push without owner approval.

---

**Waiting for owner review before proceeding with implementation.**
