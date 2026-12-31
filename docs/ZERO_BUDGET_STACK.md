# Vertex — Zero-Budget Stack Audit

Goal: run Vertex as close to $0 as possible. Hybrid rule: **our code controls the
system; free services provide infrastructure.** Nothing here is purchased without
owner approval. Limits are stated honestly — free tiers sleep, throttle, and can
change terms.

## Core (required for the product to work)

| Dependency | Role | Cost / card | Limits & risks | Own-code substitute? |
|---|---|---|---|---|
| Render (free web service) | Hosts Vertex backend | Free plan, no card for basic tier (new services may ask card verification) | Sleeps when idle (first hit slow); 512MB RAM; single instance | No — switching hosts is a project, not a weekend task. Keep. |
| Supabase (free project) | Auth + database + storage of users/credits/scans | Free, no card | Pauses after inactivity on free tier; **no PITR/backup on free**; DB size caps | No sane local substitute for a public SaaS yet. Keep + backup discipline. |
| FXSynapse (`fxsynapseai.com`) | Market structure + trade plan from candles | Free plan exists; **credits are the constraint** (~2 left when last checked) | Rate limits (429 observed); price = 15-min delayed on free | Partially: own candle math exists in `watch.js` diffing; a full SMC engine replacement is weeks of work — NOT worth it yet. Fallback plan: TwelveData free candles + own levels (future, only if FXSynapse blocks). |
| Groq (`api.groq.com`) | Vision: reads chart screenshots | Free tier, no card | Rate limits; model availability changes (`qwen/qwen3.8-27b` preview) | Gemini free as backup (below). Local Ollama vision exists in code but needs a GPU-ish machine — not viable on Render free. |
| PayPal (link-based) | Only payment rail (`PAYPAL_ONLY=true`) | No integration cost; per-transaction fees on the owner | Manual confirmation workflow (by design) | N/A — this IS the $0 payment strategy. No Whop/Binance/Peach (all disabled in code). |

## Vision / AI fallbacks (key-gated; $0 unless a key is set)
`OPENCODE_GO_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `NOTRACK_API_KEY` plus the
Q4 free-swarm providers referenced in `aiText.js`/`q4.js` (Cerebras, Mistral, SambaNova,
Together, OpenRouter, HuggingFace, Pollinations, NVIDIA, Moonshot, Perplexity, BigModel,
DashScope…). The scanner races configured providers and takes the first valid answer;
unconfigured providers cost nothing and are never called. **Gemini free (AI Studio) is the
recommended second vision key** — free, no card, kills single-provider scan failures.

## Notifications / misc (all optional, key-gated)
Resend (`RESEND_API_KEY`) email, Telegram (`api.telegram.org`), ntfy.sh, ForexNews
(`FOREXNEWS_API_KEY`), MetaApi broker linking (`METAAPI_TOKEN`, provisioning host),
Render API (ops agent/auto-deploy — **off** without key + explicit enable), GitHub API
(YouTube/ops features). None are required for the customer scan path.

## Frontend CDNs (free, no key)
Google Fonts, jsDelivr (`@supabase/supabase-js`, qrcode-generator), unpkg
(`lightweight-charts`). Self-hosting is possible later; not worth the work now.

## Already owned in our code (no dependency)
Link-click tracking (`/go/:platform` + own table), growth funnel computation,
support triage drafts, scheduler with retries, lightweight-charts rendering,
sharp image preparation. These replaced paid SaaS equivalents.

## Known free-tier risks to plan around
1. **Render sleep** — first hit after idle can take ~50s; scheduler timers only run while awake.
2. **Supabase free pause/no-backup** — weekly activity (keepalive cron SQL exists) + manual exports before migrations.
3. **FXSynapse credits** — the binding constraint today; monitor `usage` field, keep scans behind credits (already the design).
4. **Provider model churn** — Groq preview models rotate; the multi-provider race is the mitigation.
