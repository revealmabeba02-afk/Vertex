# Vertex Rebuild — Complete Architecture & Feature Inventory

## 1. Current System Inventory

### 1.1 Core Platform
| Component | File | Purpose |
|---|---|---|
| Backend server | `server/server.js` (~7,700 lines) | Express app serving all APIs, frontend, auth |
| Customer frontend | `pages/*.html`, `public/*.js` | Landing, signup, login, app, pay |
| Admin frontend | `pages/admin.html`, `public/admin-command.js` | Admin dashboard |
| Command website | `command/` (Phase 2) | Separate admin site (port 3001) |
| Database | Supabase (PostgreSQL) | 27 tables, 51 functions, RLS policies |

### 1.2 Feature Inventory

#### Customer-Facing Features
| Feature | Route | Key files | DB tables |
|---|---|---|---|
| Landing page | `/` | `pages/landing.html` | — |
| Signup | `/signup` | `pages/signup.html`, `public/auth-pages.js` | `auth.users` |
| Login | `/login` | `pages/login.html` | `auth.users` |
| Chart scanning | `/api/analyze-image` | `server/imageAnalysis.js`, `server/analysisPrompt.js` | `scan_history`, `scan_charge_log`, `free_scan_log`, `credit_balances` |
| Credits/balance | `/api/credits/*` | `server/server.js` (credits section) | `credit_balances`, `credit_orders` |
| Purchase (bank) | `/api/credits/bank-claim` | `server/server.js` | `credit_orders` |
| Purchase (PayPal) | `/api/credits/paypal-claim` | `server/server.js` | `credit_orders` |
| Purchase (Peach) | `/api/credits/peach-link` | `server/server.js` | `credit_orders` |
| Scan history | `/api/history` | `server/server.js` | `scan_history` |
| Trade journal | `/api/journal` | `server/server.js` | `trade_journal` |
| News calendar | `/api/news/calendar` | `server/server.js` | `news_signal_unlocks` |
| Broker accounts | `/api/broker/*` | `server/server.js` | `broker_accounts`, `broker_access` |
| Referrals | `/api/referral/*` | `server/server.js` | `referrals`, `referral_codes` |
| Preferences | `/api/preferences` | `server/server.js` | `user_prefs` |
| Support | `/api/support` | `server/server.js` | `support_messages` |
| Feedback | `/api/feedback` | `server/server.js` | `feedback_messages` |
| Mentorship | `/api/mentorship/apply` | `server/server.js` | — |
| Status page | `/status` | `pages/status.html` | — |

#### Admin Features
| Feature | Route | Key files | DB tables |
|---|---|---|---|
| Admin dashboard | `/admin` (hidden entry) | `pages/admin.html`, `public/admin-command.js` | — |
| User management | `/api/admin/users` | `server/server.js` | `auth.users`, `credit_balances` |
| Order management | `/api/admin/orders` | `server/server.js` | `credit_orders` |
| Mark paid | `/api/admin/orders/:id/mark-paid` | `server/server.js` | `credit_orders`, `credit_balances`, `admin_audit_log` |
| Credit adjustment | `/api/admin/credits/adjust` | `server/server.js` | `credit_balances`, `admin_audit_log` |
| Ban user | `/api/admin/users/ban` | `server/server.js` | `user_bans`, `admin_audit_log` |
| Recent scans | `/api/admin/scans/recent` | `server/server.js` | `scan_history` |
| Scan analytics | `/api/admin/analytics` | `server/server.js` | `scan_history`, `scan_failures` |
| Audit log | `/api/admin/audit-log` | `server/server.js` | `admin_audit_log` |
| Support messages | `/api/admin/support` | `server/server.js` | `support_messages` |
| Feedback messages | `/api/admin/feedback` | `server/server.js` | `feedback_messages` |
| Content posts | `/api/admin/content-posts` | `server/server.js` | `content_posts` |
| Agent roles | `/api/admin/agent-roles` | `server/agentsRoutes.js` | — |
| Agent jobs | `/api/admin/agent-jobs` | `server/agentsRoutes.js` | — |
| Agent events | `/api/admin/agent-events` | `server/agentsRoutes.js` | — |
| Error feed | `/api/admin/errors` | `server/agentsRoutes.js` | — |
| Intrusion feed | `/api/admin/intrusions` | `server/agentsRoutes.js` | — |
| Brain (AI chat) | `/api/brain` | `server/server.js` | — |
| Q2 autopilot | `/api/admin/q2` | `server/server.js` | `app_config` |
| Q3 insight | `/api/admin/q3` | `server/server.js` | `app_config` |
| Q4 config | `/api/admin/q4` | `server/server.js` | — |
| Maintenance mode | `/api/maintenance` | `server/server.js` | `app_config` |
| Weekly recap | `/api/admin/weekly-recap/send-now` | `server/server.js` | — |
| Record sale | `/api/admin/record-sale` | `server/server.js` | — |

#### Agents (4 main + 5 sub)
| Agent | ID | Role | Schedule | Permissions |
|---|---|---|---|---|
| Operator | 001 | ops/money/health | Hourly | read |
| Strategist | 002 | strategy/research | Daily 06:00 UTC | read, brief |
| Warden | 003 | provider fallback | On demand | switch_provider |
| Watchman | 004 | intrusion watch | Continuous | kick, ban |
| Q2 Drafts | q2 | drafts only | On demand | draft |
| Q3 Explainer | q3 | explain only | On demand | explain |
| P1 Digest | p1 | digest only | On demand | digest |
| OpenCode | opencode | relay | On demand | relay |
| Support | support | tickets | On demand | tickets |

#### Agent modules
| Module | File | Purpose |
|---|---|---|
| Agent definitions | `server/agents.js` | Static role/schedule/permission declarations |
| Agent events | `server/agentEvents.js` | In-memory ring buffer (300 max) |
| Error feed | `server/errorFeed.js` | In-memory ring buffer (200 max) |
| Intrusions | `server/intrusions.js` | In-memory banned set + intrusion records |
| Ops agent | `server/opsAgent.js` | 001 Operator runtime (snapshot, triage, cycles) |
| Growth agent | `server/growth.js` | 002 Intel runtime (research briefs) |
| Watcher | `server/watch.js` | 004 Watchman runtime (market data, alerts) |
| Text AI | `server/aiText.js` | 003 Warden provider fallback chain |
| Money brief | `server/moneyBrief.js` | Financial analysis for 001 |
| Agent advice | `server/agentAdvice.js` | Agent advisory logic |
| Agent doctrine | `server/agentDoctrine.js` | Agent behavioral rules |

### 1.3 Database Schema (27 tables)

| Table | Purpose | RLS? |
|---|---|---|
| `agent_config` | money_secret, admin_email, agent settings | Yes |
| `app_config` | q2_autopilot, q3_insight, maintenance_mode, etc. | Yes |
| `admin_audit_log` | Admin action audit trail | Yes |
| `broker_access` | Broker account access grants | Yes |
| `broker_accounts` | Connected broker accounts | Yes |
| `content_posts` | Social media content posts | Yes |
| `credit_balances` | User credit balances | Yes |
| `credit_orders` | Purchase orders | Yes |
| `feedback_messages` | User feedback | Yes |
| `free_scan_log` | Free scan usage tracking | Yes |
| `link_clicks` | Link click analytics | Yes |
| `news_signal_unlocks` | News signal credit unlocks | Yes |
| `nudge_log` | User nudge notifications | Yes |
| `referral_codes` | Referral code generation | Yes |
| `referrals` | Referral tracking | Yes |
| `scan_charge_log` | Scan charge tracking (idempotency) | Yes |
| `scan_failures` | Failed scan records | Yes |
| `scan_history` | Completed scan results | Yes |
| `scan_recovery_log` | Orphaned charge recovery | Yes |
| `source_visits` | Traffic source tracking | Yes |
| `support_config` | Support secret (F-18) | Yes |
| `support_messages` | Support tickets + AI suggestions | Yes |
| `support_security_audit` | F-19 security audit | Yes |
| `trade_journal` | User trade journal entries | Yes |
| `user_bans` | Banned users | Yes |
| `user_prefs` | User preferences | Yes |
| `user_sources` | User acquisition source | Yes |

### 1.4 Security Controls

| Control | Implementation | Location |
|---|---|---|
| Hidden admin entry | `ADMIN_ENTRY_KEY` (constant-time comparison) | `server/server.js` |
| Admin PIN | HMAC-SHA256, 12-hour cookie, rate-limited (5/15min) | `server/server.js` |
| Supabase auth | Bearer token validation against `auth/v1/user` | `requireUser()` |
| Admin email gate | `ADMIN_EMAIL` check on all `/api/admin/*` | Every admin route |
| Rate limiting | Per-IP and per-account limits | `express-rate-limit` |
| RLS policies | Row-level security on all tables | Supabase (F-18 through F-22) |
| Function privileges | Revoked from anon/authenticated where appropriate | Supabase migrations |
| Intrusion detection | In-memory banned set, auto-kick at 3 intrusions | `server/intrusions.js` |
| Error feed | Ring buffer of real errors | `server/errorFeed.js` |
| Isolation mode | `VERTEX_ISOLATION=1` blocks outbound, skips .env | `server/isolation.js` |
| Scan charging | Upfront charge, refund on failure, idempotency keys | `server/server.js` |

### 1.5 External Dependencies

| Dependency | Purpose | Cost | Required? |
|---|---|---|---|
| Supabase (PostgreSQL) | Database, auth, RLS | Free tier (no backups) | Yes |
| FXSynapse AI | Chart analysis (vision) | Paid per scan | Yes (for scanning) |
| Anthropic (Claude) | AI text generation | Paid per token | Optional (fallback) |
| Google Gemini | AI text/vision | Free tier | Optional (fallback) |
| Groq | AI text/vision | Free tier | Optional (fallback) |
| Render | Hosting | Free tier | Yes (for deployment) |
| Resend | Email | Free tier | Optional |
| Meta (WhatsApp) | Owner alerts | Free tier | Optional |
| Gmail (IMAP) | P1 inbox | Free | Optional |
| Binance Pay | Payments | Free | Optional |
| PayPal | Payments | Free | Optional |
| Peach Payments | Payments | Free | Optional |
| YoCo | Payments | Free | Optional |
| YouTube API | Video upload | Free | Optional |
| MetaAPI | Broker connection | Free tier | Optional |

---

## 2. Reuse / Rewrite / Retire Decisions

### REUSE (keep as-is, import into new architecture)
- `server/agents.js` — agent definitions (9 agents)
- `server/agentEvents.js` — event ring buffer
- `server/errorFeed.js` — error ring buffer
- `server/intrusions.js` — intrusion tracking
- `server/isolation.js` — isolation guard
- `server/watch.js` — market watcher
- `server/growth.js` — growth agent
- `server/opsAgent.js` — ops agent
- `server/moneyBrief.js` — financial analysis
- `server/aiText.js` — AI provider chain
- `server/notify.js` — notification system
- `server/imageAnalysis.js` — image handling
- `server/analysisPrompt.js` — analysis prompts
- `server/analysisMapper.js` — result mapping
- `server/supportBrain.js` — support triage
- `server/supportReplyPolicy.js` — reply policy
- `server/q3Token.js` — Q3 token management
- `server/q4.js` — Q4 config
- `server/nudge.js` — nudge system
- `server/p1.js` — P1 digest
- All Supabase SQL migrations (F-18 through F-22, support, credits, etc.)
- `command/` website (Phase 2 — separate admin interface)

### REWRITE (rebuild with improvements)
- `server/server.js` — monolithic 7,700-line file → split into modular routers
- `pages/admin.html` + `public/admin-command.js` — → Vertex Command (already designed)
- `pages/app.html` + `public/app.js` — → new customer app (cleaner, mobile-first)
- `pages/landing.html` — → new landing page (simpler, faster)
- Auth flow — → cleaner Supabase auth integration
- Payment flow — → unified checkout (single entry point)
- Scan flow — → cleaner upload → analyze → result flow

### RETIRE (remove from new architecture)
- Whop payment integration (already removed in F-22)
- Q2 autopilot (already disabled in F-18)
- Q3 insight (already disabled in F-20)
- Legacy `use_scan()` function (already dropped)
- Legacy `refund_scan()` function (already dropped)
- `admin_set_q2_autopilot()` / `get_q2_autopilot()` (already dropped)
- `admin_reply_support_message()` (revoked)
- `system_set_feedback_reply()` (revoked)
- `peach_credit_by_email()` (kept but deprecated)
- Old admin HTML (`pages/admin.html`) — replaced by Vertex Command
- `pages/brain.html` (customer-facing) — replaced by Command Central Brain

---

## 3. New Architecture

### 3.1 Core principle: ONE Vertex Core

```
┌─────────────────────────────────────────────────────────────────┐
│                        VERTEX CORE                               │
│  (Single backend: server/core.js)                                │
│                                                                  │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────┐   │
│  │ Auth Module  │  │ Scan Module  │  │ Credits Module       │   │
│  │ (Supabase)   │  │ (FXSynapse)  │  │ (balance, orders)    │   │
│  └──────────────┘  └──────────────┘  └──────────────────────┘   │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────┐   │
│  │ Agent Module │  │ Content Mod. │  │ Notify Module        │   │
│  │ (001-004)    │  │ (posts, etc) │  │ (email, WhatsApp)    │   │
│  └──────────────┘  └──────────────┘  └──────────────────────┘   │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  Shared Middleware: auth, rate-limit, isolation, logging  │   │
│  └──────────────────────────────────────────────────────────┘   │
└────────────┬────────────────────────────┬──────────────────────┘
             │                            │
┌────────────▼────────────┐  ┌────────────▼──────────────────────┐
│   CUSTOMER VERTEX       │  │   VERTEX COMMAND                   │
│   (port 3000)           │  │   (port 3001)                      │
│                         │  │                                    │
│   Landing, Signup,      │  │   Dashboard, Workforce, Brain,      │
│   Login, App, Pay       │  │   Tasks, Finance, Growth, Health,   │
│                         │  │   Security, Approvals, Audit,       │
│   Mobile-first          │  │   Customers, Settings              │
│   Simple, fast          │  │                                    │
│                         │  │   Desktop-first, dense info         │
└─────────────────────────┘  └────────────────────────────────────┘
             │                            │
             └────────────┬───────────────┘
                          │
┌─────────────────────────▼──────────────────────────────────────┐
│                    SUPABASE (Production DB)                    │
│  Project: xeqxxyamqyocjjgbgjaj (Vertex)                       │
│  27 tables, 51 functions, RLS policies, agent_config           │
└────────────────────────────────────────────────────────────────┘
```

### 3.1 Module structure
```
server/
├── core.js              (main Express app, middleware, routing)
├── modules/
│   ├── auth.js          (Supabase auth, requireUser, admin gate)
│   ├── scan.js          (chart analysis, charging, history)
│   ├── credits.js       (balance, orders, payments)
│   ├── agents.js        (agent definitions, events, intrusions)
│   ├── content.js       (posts, social, referrals)
│   ├── notify.js        (email, WhatsApp, ntfy)
│   ├── watch.js         (market watcher)
│   ├── growth.js        (growth agent)
│   └── health.js        (health checks, status)
├── middleware/
│   ├── isolation.js     (isolation guard)
│   ├── rateLimit.js     (rate limiting)
│   ├── auth.js          (auth middleware)
│   └── logging.js       (error feed, agent events)
└── config.js            (environment, constants)
```

### 3.2 Customer Vertex (port 3000)
- **Simplicity-first:** Landing → Signup → App → Scan → Result
- **Mobile-first:** Touch-optimized, large tap targets, swipe navigation
- **Black/gold/orange identity:** Preserved from original Vertex
- **No admin features:** No admin routes, no agent controls, no financial write actions
- **Pages:** landing, signup, login, app, pay, status, terms, privacy

### 3.3 Vertex Command (port 3001)
- **Desktop-first:** Dense information, sidebar navigation, data tables
- **Dark navy/graphite:** Electric blue/cyan/violet accents
- **Read-only by default:** All data display is read-only; writes require PIN re-verification
- **12 sections:** Overview, Workforce, Brain, Tasks, Finance, Growth, Health, Security, Approvals, Audit, Customers, Settings
- **Separate auth:** Entry key + PIN + Supabase auth (owner only)

### 3.4 Four agents (unchanged)
| Agent | Role | Schedule | Permissions |
|---|---|---|---|
| 001 Operator | ops/money/health | Hourly | read |
| 002 Intel | strategy/research | Daily 06:00 UTC | read, brief |
| 003 Warden | provider fallback | On demand | switch_provider |
| 004 Watchman | intrusion watch | Continuous | kick, ban |

Agents are **not replaced**. They are integrated into Vertex Core as a module. Their in-memory event buffers are preserved. Persistent storage is a future enhancement (requires migration approval).

---

## 4. Production Dependencies

### Required for operation
| Dependency | Purpose | Cost | Fallback |
|---|---|---|---|
| Supabase (PostgreSQL) | Database + auth | Free tier | None (required) |
| FXSynapse AI | Chart analysis | Paid per scan | None (required for scanning) |
| Render | Hosting | Free tier | None (required for deployment) |

### Optional (feature-gated)
| Dependency | Purpose | Cost | Fallback |
|---|---|---|---|
| Anthropic (Claude) | AI text | Paid per token | Gemini → Groq → NoTrack |
| Google Gemini | AI text/vision | Free tier | Groq → NoTrack |
| Groq | AI text/vision | Free tier | NoTrack (deterministic) |
| Resend | Email | Free tier | Disabled |
| Meta (WhatsApp) | Owner alerts | Free tier | Disabled |
| Gmail (IMAP) | P1 inbox | Free | Disabled |
| Binance/PayPal/Peach/YoCo | Payments | Free | Bank transfer (manual) |

### Security risks
| Risk | Mitigation |
|---|---|
| Supabase Free tier (no backups) | Logical backup script (`docs/VERTEX_LOGICAL_BACKUP_*.json`) |
| FXSynapse API key exposure | Server-side only, never in frontend |
| Admin entry key leakage | PIN required after entry, rate-limited |
| SQL injection | Parameterized queries, RLS policies |
| XSS | Input sanitization, CSP headers |
| CSRF | SameSite cookies + Authorization header |
| Agent overreach | No money movement, no customer contact, no deployment without approval |

---

## 5. Phased Rebuild Plan

### Phase 1 — Foundation (Week 1)
**Goal:** Set up modular backend, preserve all existing functionality.

1. Create `server/core.js` with modular router structure.
2. Split `server/server.js` into modules (auth, scan, credits, agents, content, notify, watch, growth, health).
3. Move shared middleware (isolation, rateLimit, auth, logging) to `server/middleware/`.
4. Create `server/config.js` for environment/constants.
5. Verify all existing APIs still work (offline checks + manual testing).
6. **Test:** Run full offline check suite (7/7 scripts). Boot in isolation mode.

**Deliverable:** Modular backend with identical functionality. No new features.

### Phase 2 — Customer Vertex (Week 2)
**Goal:** Rebuild customer-facing website with simpler, mobile-first design.

1. Create new `customer/` directory with pages and assets.
2. Rebuild landing page (simpler, faster, mobile-first).
3. Rebuild signup/login (cleaner Supabase auth integration).
4. Rebuild app page (scan upload → result flow, simpler UI).
5. Rebuild pay page (unified checkout).
6. Preserve black/gold/orange identity.
7. **Test:** Full customer journey (signup → login → scan → result → pay) in isolation mode (UI only) and with staging credentials (if available).

**Deliverable:** Customer Vertex that looks and works better but does the same things.

### Phase 3 — Vertex Command (Week 3)
**Goal:** Complete the separate admin website (already scaffolded).

1. Wire all 12 sections to real backend data.
2. Implement mobile responsive layout.
3. Add charts (read-only, from backend data).
4. Implement PIN re-verification for write actions.
5. Add audit trail display.
6. **Test:** All 12 sections load data. Mobile layout works. Auth flow works. API isolation verified.

**Deliverable:** Fully functional Vertex Command admin website.

### Phase 4 — Integration & Testing (Week 4)
**Goal:** End-to-end testing, security audit, performance.

1. Run complete offline check suite (all scripts).
2. Test customer journey with staging (if available) or production (with test accounts).
3. Test admin journey (all 12 sections, all write actions).
4. Security audit: verify no secret exposure, no unauthorized access, no CSRF vulnerabilities.
5. Performance: page load times, API response times, memory usage.
6. **Test:** Full regression suite + manual testing.

**Deliverable:** Tested, secure, performant system ready for deployment.

### Phase 5 — Deployment (Week 5, requires owner approval)
**Goal:** Deploy to Render with rollback capability.

1. Create rollback tag (`git tag v1.0-pre-rebuild`).
2. Deploy Vertex Core + Customer Vertex (port 3000).
3. Deploy Vertex Command (port 3001) or as separate service.
4. Verify health checks on both services.
5. Monitor for 24 hours.
6. **Test:** Smoke test all critical paths.

**Deliverable:** Production deployment with rollback capability.

---

## 6. Testing Requirements

### Unit tests (offline, no DB)
- All existing `scripts/*-check.js` scripts must pass.
- New check scripts for modular backend (if needed).
- Agent event persistence (local file mode).

### Integration tests (requires staging or production)
- Customer signup → login → scan → result → pay flow.
- Admin login → all 12 sections → write actions → audit trail.
- Agent execution → event recording → job board display.
- Intrusion detection → auto-kick → ban enforcement.

### Security tests
- No secret exposure in frontend code.
- No unauthorized access to admin routes.
- No CSRF on state-changing requests.
- No SQL injection in any input.
- No XSS in any rendered content.

### Performance tests
- Page load < 2s on 3G.
- API response < 500ms for read operations.
- Memory usage < 300MB (Render free tier limit).
- Scan processing < 30s (FXSynapse latency).

---

## 7. What We Will NOT Do

- ❌ Delete or overwrite existing projects (original source and backup protected).
- ❌ Modify original source or backup.
- ❌ Run production SQL.
- ❌ Create production users or orders.
- ❌ Expose secrets.
- ❌ Deploy or push without owner approval.
- ❌ Consume paid API credits (FXSynapse).
- ❌ Contact customers.
- ❌ Create unnecessary new agents.
- ❌ Invent fake data or statistics.

---

## 8. Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Supabase Free tier (no backups) | Data loss | Logical backup script + manual export before changes |
| FXSynapse API costs | Budget overrun | Isolation mode for testing, no scans in dev |
| Monolithic server.js (7,700 lines) | Hard to maintain | Modular split in Phase 1 |
| In-memory agent events | Lost on restart | Local file persistence (dev), DB persistence (future) |
| No staging environment | Can't test safely | Use isolation mode for UI, production for integration (carefully) |
| Node version mismatch (v22 vs v26) | Runtime differences | Document in package.json engines field |
| Admin PIN in environment | Brute force risk | Rate limiting (5/15min) + auto-kick |
| No real-time updates | Stale data | 30s polling (acceptable for admin) |

---

## 9. Success Criteria

Phase 1 (Foundation) is complete when:
- [ ] Modular backend with identical functionality
- [ ] All offline checks pass (7/7)
- [ ] Server boots in isolation mode without errors
- [ ] No regressions in customer or admin functionality

Phase 2 (Customer Vertex) is complete when:
- [ ] New customer website loads and navigates correctly
- [ ] Signup/login work (with Supabase credentials)
- [ ] Scan flow works (with FXSynapse key)
- [ ] Pay flow works (with payment provider configured)
- [ ] Mobile responsive (320px+)
- [ ] Black/gold/orange identity preserved

Phase 3 (Vertex Command) is complete when:
- [ ] All 12 sections load real data
- [ ] Auth flow works (entry key → PIN → dashboard)
- [ ] API isolation verified (non-whitelisted blocked)
- [ ] Mobile responsive (320px+)
- [ ] No fake data or statistics

Phase 4 (Integration) is complete when:
- [ ] Full offline check suite passes
- [ ] End-to-end customer journey tested
- [ ] End-to-end admin journey tested
- [ ] Security audit passed
- [ ] Performance within limits

Phase 5 (Deployment) is complete when:
- [ ] Rollback tag created
- [ ] Both services deployed and healthy
- [ ] 24-hour monitoring passed
- [ ] Smoke test passed

---

**This document is the complete rebuild plan. Awaiting owner review before starting Phase 1.**