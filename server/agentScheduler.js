// Vertex Agent Scheduler — autonomous agent execution.
//
// Runs agents on configurable intervals:
//   001 Operator: hourly health check + money brief
//   002 Intel: daily research brief
//   003 Warden: on-demand provider check (triggered by failures)
//   004 Watchman: continuous market watch (every 30 min during market hours)
//
// Uses setInterval with .unref() so it doesn't keep the process alive.
// All scheduled runs log to agentEvents and agentEngine.

const { logAgentEvent } = require("./agentEvents");
const { getAgentById } = require("./agents");
const connector = require("./agentConnector");
const engine = require("./agentEngine");
const modelProvider = require("./modelProvider");

// Scheduler state
const SCHEDULERS = {};
const PAUSED = new Set(); // NOTE: in-memory only — pause state does NOT survive restart (yet).
const IN_FLIGHT = {};
const FAILURES = []; // newest-first, capped; in-memory failure records
const LAST_ERROR = {}; // agentId -> {message, at} of the last failed run
const LAST_SUCCESS = {}; // agentId -> ISO time of last success
const SCHEDULED_AGENTS = ["001", "002", "004"];
let _schedulerRunning = false;
let _startedAt = null;

// Optional local persistence for pause state, same opt-in gate as the engine
// (AGENT_EVENTS_PERSIST=local). Default OFF: pause state is in-memory only and
// getSchedulerStatus().pausePersisted honestly reports false. Production
// persistence belongs to the approved Supabase migration (P1), not this file.
const fs = require("fs");
const path = require("path");
const PAUSE_PERSIST = process.env.AGENT_EVENTS_PERSIST === "local";
const PAUSE_FILE = process.env.AGENT_SCHEDULER_PERSIST_FILE || path.join(__dirname, ".agent-scheduler.local.json");
try {
  if (PAUSE_PERSIST && fs.existsSync(PAUSE_FILE)) {
    const saved = JSON.parse(fs.readFileSync(PAUSE_FILE, "utf8"));
    if (Array.isArray(saved.paused)) {
      for (const id of saved.paused) if (SCHEDULED_AGENTS.includes(id)) PAUSED.add(id);
      console.log(`[AgentScheduler] Restored paused schedules from local file: ${Array.from(PAUSED).join(", ") || "none"}`);
    }
  }
} catch (err) {
  console.error("[AgentScheduler] Could not load pause state:", err.message);
}
function persistPauses() {
  if (!PAUSE_PERSIST) return;
  try {
    fs.writeFileSync(PAUSE_FILE, JSON.stringify({ paused: Array.from(PAUSED), savedAt: new Date().toISOString() }), { mode: 0o600 });
  } catch (err) {
    console.error("[AgentScheduler] Could not persist pause state:", err.message);
  }
}

// Reliability policy (env-tunable for tests; defaults are production-safe).
function retryPolicy() {
  const num = (name, fallback) => {
    const v = Number(process.env[name]);
    return Number.isFinite(v) && v > 0 ? v : fallback;
  };
  return {
    maxAttempts: Math.min(5, Math.max(1, Math.floor(num("SCHEDULER_MAX_ATTEMPTS", 3)))),
    baseDelayMs: num("SCHEDULER_RETRY_BASE_MS", 30000),
    maxDelayMs: num("SCHEDULER_RETRY_MAX_MS", 300000),
    jobTimeoutMs: num("SCHEDULER_JOB_TIMEOUT_MS", 240000)
  };
}

function recordFailure(agentId, message, attempts, ms) {
  const rec = { agent: agentId, error: String(message || "unknown").slice(0, 300), attempts, ms: Math.round(ms || 0), at: new Date().toISOString() };
  LAST_ERROR[agentId] = rec;
  FAILURES.unshift(rec);
  if (FAILURES.length > 50) FAILURES.length = 50;
  // Learning: a retry-exhausted failure becomes a durable lesson in the
  // agent's memory (consolidation dedupes repeats, keeping the newest).
  try {
    engine.addAgentMemory(agentId, {
      content: `LESSON after ${attempts} attempt(s): ${rec.error}`,
      source: "learning",
      verified: false
    });
  } catch { /* memory is best-effort; the failure record above still stands */ }
  return rec;
}

function canScheduledRun(agentId) {
  // Duplicate-job protection: never start a scheduled run while one is in
  // flight for the same agent.
  return _schedulerRunning && !PAUSED.has(agentId) && connector.isAgentConnected(agentId) && !IN_FLIGHT[agentId];
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Run one scheduled job with timeout, bounded exponential-backoff retries,
// and failure recording. Manual runs do NOT go through here (owner-initiated,
// never retried automatically). A result of {ok:false} from runAgentTask
// counts as a failure for retry purposes.
async function runScheduledWithRetry(agentId, taskName, jobFn) {
  if (IN_FLIGHT[agentId]) return { ok: false, skipped: true, reason: "already-running" };
  const policy = retryPolicy();
  let lastError = "unknown";
  const startedAll = Date.now();
  for (let attempt = 1; attempt <= policy.maxAttempts; attempt += 1) {
    if (!canScheduledRun(agentId) && attempt > 1) break;
    let timeoutTimer = null;
    try {
      const raced = await Promise.race([
        jobFn(),
        new Promise((_, reject) => {
          timeoutTimer = setTimeout(() => {
            const e = new Error(`${taskName} timed out after ${policy.jobTimeoutMs}ms`);
            e.code = "job_timeout";
            reject(e);
          }, policy.jobTimeoutMs);
        })
      ]);
      clearTimeout(timeoutTimer);
      if (raced && raced.ok === false) throw new Error(raced.error || `${taskName} failed`);
      return raced;
    } catch (err) {
      clearTimeout(timeoutTimer);
      lastError = err.message || String(err);
      if (attempt >= policy.maxAttempts) break;
      const delay = Math.min(policy.maxDelayMs, policy.baseDelayMs * Math.pow(2, attempt - 1));
      logAgentEvent(agentId, false, `${taskName} attempt ${attempt} failed (${lastError}); retrying in ${Math.round(delay / 1000)}s`, null);
      await sleep(delay);
      if (!canScheduledRun(agentId)) break; // paused/stopped/disconnected mid-retry
    }
  }
  recordFailure(agentId, lastError, policy.maxAttempts, Date.now() - startedAll);
  logAgentEvent(agentId, false, `${taskName} failed after retries: ${lastError}`, Date.now() - startedAll);
  return { ok: false, error: lastError, attempts: policy.maxAttempts };
}

function beginRun(agentId) {
  IN_FLIGHT[agentId] = (IN_FLIGHT[agentId] || 0) + 1;
}

function endRun(agentId) {
  IN_FLIGHT[agentId] = Math.max(0, (IN_FLIGHT[agentId] || 1) - 1);
  if (IN_FLIGHT[agentId] === 0) delete IN_FLIGHT[agentId];
}

// Run an agent task with timing and error handling
async function runAgentTask(agentId, taskName, taskFn) {
  beginRun(agentId);
  const started = Date.now();
  try {
    const result = await taskFn();
    const ms = Date.now() - started;
    // Honest status: a job that could only partially do its work (e.g. its
    // data provider was unavailable) is NOT a success. Record it as failed/
    // partial so status, events and the retry wrapper all tell the truth.
    if (result && result.partial === true) {
      const reason = String(result.partialReason || "partial completion").slice(0, 300);
      LAST_ERROR[agentId] = { message: reason, at: new Date().toISOString() };
      engine.updatePerfMetrics(agentId, false);
      engine.recordTaskDuration(agentId, ms);
      logAgentEvent(agentId, false, `${taskName} PARTIAL: ${reason}`, ms);
      engine.addAgentMemory(agentId, { content: `Task partially completed: ${taskName} — ${reason}`, source: "scheduler", verified: false });
      return { ok: false, partial: true, error: reason, result, ms };
    }
    LAST_SUCCESS[agentId] = new Date().toISOString();
    delete LAST_ERROR[agentId];
    engine.updatePerfMetrics(agentId, true);
    engine.recordTaskDuration(agentId, ms);
    logAgentEvent(agentId, true, `${taskName}: ${JSON.stringify(result).slice(0, 200)}`, ms);
    engine.addAgentMemory(agentId, { content: `${taskName} completed: ${JSON.stringify(result).slice(0, 500)}`, source: "scheduler" });
    return { ok: true, result, ms };
  } catch (err) {
    const ms = Date.now() - started;
    engine.updatePerfMetrics(agentId, false);
    engine.recordTaskDuration(agentId, ms);
    logAgentEvent(agentId, false, `${taskName} failed: ${err.message}`, ms);
    engine.addAgentMemory(agentId, { content: `Task failed: ${taskName} — ${err.message}`, source: "scheduler", verified: false });
    return { ok: false, error: err.message, ms };
  } finally {
    endRun(agentId);
  }
}

// 001 Operator: hourly health check
async function runOperatorHealthCheck() {
  return runAgentTask("001", "Hourly health check", async () => {
    const tools = require("./agentTools");
    const health = await tools.executeTool("health_check", {}, "001", {});
    const errors = await tools.executeTool("error_summary", {}, "001", {});
    const system = await tools.executeTool("system_status", {}, "001", {});

    // Use AI to analyze if available
    let analysis = null;
    if (modelProvider.hasOllama()) {
      try {
        const healthData = JSON.stringify(health.result || {});
        const errorData = JSON.stringify(errors.result || {});
        analysis = await modelProvider.callOllama({
          system: "You are 001 Operator, Vertex's infrastructure monitor. Analyze this health data and report any issues. Be concise.",
          messages: [{ role: "user", content: `Health: ${healthData}\nErrors: ${errorData}` }],
          maxTokens: 200,
          temperature: 0.3
        });
      } catch (err) {
        analysis = "AI analysis unavailable: " + err.message;
      }
    }

    return {
      health: health.result,
      errors: errors.result,
      system: system.result,
      analysis: analysis || "No AI analysis available"
    };
  });
}

// 002 Intel: daily research brief
async function runIntelBrief() {
  return runAgentTask("002", "Daily research brief", async () => {
    const tools = require("./agentTools");
    const research = await tools.executeTool("research_brief", {}, "002", {});
    const growth = await tools.executeTool("growth_metrics", {}, "002", {});

    let brief = null;
    if (modelProvider.hasOllama()) {
      try {
        brief = await modelProvider.callOllama({
          system: "You are 002 Intel, Vertex's research agent. Produce a concise daily brief based on the data provided.",
          messages: [{ role: "user", content: `Research: ${JSON.stringify(research.result)}\nGrowth: ${JSON.stringify(growth.result)}` }],
          maxTokens: 300,
          temperature: 0.4
        });
      } catch (err) {
        brief = "AI brief unavailable: " + err.message;
      }
    }

    // Honest status: a tool-level error (provider unavailable in this
    // runtime) must not read as a successful research job.
    const researchErr = (research && (research.error || (research.result && research.result.error))) || null;
    const growthErr = (growth && (growth.error || (growth.result && growth.result.error))) || null;
    const problems = [];
    if (researchErr) problems.push(`research_brief: ${researchErr}`);
    if (growthErr) problems.push(`growth_metrics: ${growthErr}`);
    const waitingForProvider = Boolean(researchErr && growthErr);

    // Store the brief in shared memory — only when at least one source
    // actually answered; never store a brief built on provider errors.
    if (brief && problems.length < 2) {
      engine.addSharedMemory({
        content: brief,
        source: "002",
        tags: ["intel", "brief", "daily"],
        confidence: 0.8,
        verified: false
      });
    }

    return {
      research: research.result,
      growth: growth.result,
      brief: brief || "No AI available",
      partial: problems.length > 0,
      partialReason: problems.length ? problems.join("; ") : null,
      waitingForProvider
    };
  });
}

// 003 Warden: provider security check
async function runWardenCheck() {
  return runAgentTask("003", "Provider security check", async () => {
    const tools = require("./agentTools");
    const providerStatus = await tools.executeTool("provider_status", {}, "003", {});
    const securityAudit = await tools.executeTool("security_audit", {}, "003", {});
    const permCheck = await tools.executeTool("permission_check", {}, "003", {});

    let analysis = null;
    if (modelProvider.hasOllama()) {
      try {
        analysis = await modelProvider.callOllama({
          system: "You are 003 Warden, Vertex's security agent. Analyze provider health and security audit results. Report any concerns.",
          messages: [{ role: "user", content: `Providers: ${JSON.stringify(providerStatus.result)}\nSecurity: ${JSON.stringify(securityAudit.result)}\nPermissions: ${JSON.stringify(permCheck.result)}` }],
          maxTokens: 300,
          temperature: 0.3
        });
      } catch (err) {
        analysis = "AI analysis unavailable: " + err.message;
      }
    }

    return {
      providers: providerStatus.result,
      security: securityAudit.result,
      permissions: permCheck.result,
      analysis: analysis || "No AI available"
    };
  });
}

// 004 Watchman: intrusion and alert check
async function runWatchmanCheck() {
  return runAgentTask("004", "Intrusion and alert check", async () => {
    const tools = require("./agentTools");
    const intrusionCheck = await tools.executeTool("intrusion_check", {}, "004", {});
    const alertSummary = await tools.executeTool("alert_summary", {}, "004", {});

    let analysis = null;
    if (modelProvider.hasOllama()) {
      try {
        analysis = await modelProvider.callOllama({
          system: "You are 004 Watchman, Vertex's security monitor. Analyze intrusion and alert data. Report any threats.",
          messages: [{ role: "user", content: `Intrusions: ${JSON.stringify(intrusionCheck.result)}\nAlerts: ${JSON.stringify(alertSummary.result)}` }],
          maxTokens: 300,
          temperature: 0.3
        });
      } catch (err) {
        analysis = "AI analysis unavailable: " + err.message;
      }
    }

    return {
      intrusions: intrusionCheck.result,
      alerts: alertSummary.result,
      analysis: analysis || "No AI available"
    };
  });
}

// --- Operator daily planner (Elite upgrade) ---------------------------------
// 001 Operator reviews the day's evidence (recent job failures, paused
// schedules, perf metrics), consolidates duplicate memories, delegates the
// useful follow-ups to the right agents, and records a daily report in its
// own memory. Delegations go through engine.delegateTask (001 has "read"),
// so every handoff is audited with a task id. The planner NEVER creates a
// second copy of a task that is already open, and it only proposes work —
// sensitive actions still need owner approval elsewhere.
let _lastPlanDate = null;

// Team split (Elite upgrade): one shared goal broken into per-agent parts.
// Operator owns the split; each agent receives only its own part as a real
// delegated task. Parts are evidence-based standing duties, not busywork:
// growth evidence -> Intel, service health -> Watchman, security review ->
// Warden, yesterday's digest -> P1, explain-anything -> Q3.
function teamSplitParts() {
  return [
    { to: "002", title: "Daily team part: growth evidence review", description: "Intel: check the growth funnel and note the weakest stage with numbers. No invented traffic.", priority: "normal" },
    { to: "004", title: "Daily team part: service health summary", description: "Watchman: summarise scanner/auth/payment health from recorded checks; report only measured results.", priority: "normal" },
    { to: "003", title: "Daily team part: security review", description: "Warden: review provider status, permissions and any intrusion records; report findings, change nothing.", priority: "normal" },
    { to: "p1", title: "Daily team part: digest of yesterday", description: "P1: digest recorded agent activity and failures from the last 24h into one short summary for Operator.", priority: "low" }
  ];
}

// Split one goal across agents and delegate each part (001 must have read).
function delegateSplit(goalTitle, parts) {
  const created = [];
  for (const part of parts || []) {
    const r = engine.delegateTask("001", part.to, {
      title: `${goalTitle} — ${part.title}`,
      description: part.description || "",
      priority: part.priority || "normal"
    });
    if (r && !r.error) created.push(r.task);
  }
  return created;
}

function planDailyWork() {
  const today = new Date().toISOString().slice(0, 10);
  const status = getSchedulerStatus();
  const created = [];
  const queue = typeof engine.getTaskQueue === "function" ? engine.getTaskQueue() : [];
  const hasOpen = (needle) => queue.some((t) =>
    String(t.title || "").toLowerCase().includes(needle) &&
    ["assigned", "in_progress", "pending"].includes(String(t.status || "assigned").toLowerCase()));

  // 1. Repeated failures -> Warden investigates (provider/permission lens).
  const failedAgents = [...new Set((status.failures || []).map((f) => f.agent))].filter((a) => a && a !== "003" && a !== "system");
  if (failedAgents.length && !hasOpen("investigate repeated failures")) {
    const r = engine.delegateTask("001", "003", {
      title: `Investigate repeated failures: ${failedAgents.join(", ")}`,
      description: `Scheduler recorded failures for ${failedAgents.join(", ")}. Check provider status and permissions; report cause without changing production.`,
      priority: "high"
    });
    if (r && !r.error) created.push(r.task);
  }

  // 1b. Team split: the daily review is shared work — each agent takes its
  // own part instead of everyone doing everything. Dedupe by open title.
  for (const part of teamSplitParts()) {
    if (hasOpen(part.title.toLowerCase())) continue;
    const r = engine.delegateTask("001", part.to, {
      title: part.title,
      description: part.description,
      priority: part.priority || "normal"
    });
    if (r && !r.error) created.push(r.task);
  }

  // 2. Growth: Intel reviews the funnel drop-off (one open task at a time).
  if (!hasOpen("growth funnel")) {
    const r = engine.delegateTask("001", "002", {
      title: "Review growth funnel drop-off and propose one improvement",
      description: "Use /api/admin/growth/funnel evidence: identify the weakest stage and propose one concrete, measurable improvement for owner approval.",
      priority: "normal"
    });
    if (r && !r.error) created.push(r.task);
  }

  // 3. Self-evaluation: weakest measured agent (enough samples) gets a
  // focused review task — learning from track record, not guessing.
  const perf = typeof engine.getPerfMetrics === "function" ? engine.getPerfMetrics() : {};
  let weakest = null;
  for (const [id, m] of Object.entries(perf || {})) {
    if (!m || !(m.tasks >= 3)) continue;
    if (!weakest || m.successRate < weakest.successRate) weakest = { agent: id, successRate: m.successRate, tasks: m.tasks };
  }
  if (weakest && weakest.successRate < 50 && !hasOpen(`review low success rate: ${weakest.agent}`)) {
    const r = engine.delegateTask("001", weakest.agent === "001" ? "003" : weakest.agent, {
      title: `Review low success rate: ${weakest.agent} (${weakest.successRate}% of ${weakest.tasks})`,
      description: `Measured success rate for ${weakest.agent} is ${weakest.successRate}% over ${weakest.tasks} recorded runs. Review recent LESSON memories and failures; report the likely cause and one fix. No production changes.`,
      priority: "high"
    });
    if (r && !r.error) created.push(r.task);
  }
  const consolidated = typeof engine.consolidateMemories === "function"
    ? engine.consolidateMemories()
    : { agentRemoved: 0, sharedRemoved: 0 };
  const duplicatesRemoved = (consolidated.agentRemoved || 0) + (consolidated.sharedRemoved || 0);

  // 4. Daily report into Operator memory (visible in Command workforce).
  const report = {
    date: today,
    failedAgents,
    tasksCreated: created.length,
    createdTaskIds: created.map((t) => t && t.id).filter(Boolean),
    duplicatesRemoved,
    perfAgentsMeasured: Object.keys(perf || {}).length,
    weakestAgent: weakest,
    paused: status.paused,
    running: status.running,
    pausePersisted: status.pausePersisted
  };
  engine.addAgentMemory("001", {
    content: `Daily plan ${today}: failed=[${failedAgents.join(",") || "none"}] tasksCreated=${created.length} duplicatesRemoved=${duplicatesRemoved} perfAgents=${report.perfAgentsMeasured} weakest=${weakest ? `${weakest.agent}@${weakest.successRate}%` : "none"} paused=[${status.paused.join(",") || "none"}]`,
    source: "operator-plan"
  });
  logAgentEvent("001", true, `Daily plan: ${created.length} task(s) delegated, ${duplicatesRemoved} duplicate memories removed, failed=[${failedAgents.join(",") || "none"}]`, null);
  _lastPlanDate = today;
  return { ok: true, date: today, report, created };
}

// Start all schedulers
function startSchedulers() {
  if (_schedulerRunning) return { ok: true, running: true };
  _schedulerRunning = true;
  _startedAt = new Date().toISOString();
  const recovered = _startedAt !== null;

  const tick = (agentId, jobFn) => {
    if (!canScheduledRun(agentId)) return;
    runScheduledWithRetry(agentId, jobFn.name || agentId, jobFn).catch((err) => console.error(`${agentId} scheduler error:`, err.message));
  };

  // 001 Operator: hourly (every 60 min)
  SCHEDULERS["001"] = setInterval(() => tick("001", runOperatorHealthCheck), 60 * 60 * 1000);
  SCHEDULERS["001"].unref();

  // 002 Intel: daily (every 24 hours, but first run after 5 min)
  SCHEDULERS["002"] = setTimeout(() => {
    tick("002", runIntelBrief);
    SCHEDULERS["002"] = setInterval(() => tick("002", runIntelBrief), 24 * 60 * 60 * 1000);
    SCHEDULERS["002"].unref();
  }, 5 * 60 * 1000);
  SCHEDULERS["002"].unref();

  // 003 Warden: on-demand (triggered by failures, no automatic schedule)
  // 004 Watchman: every 30 min during market hours
  SCHEDULERS["004"] = setInterval(() => tick("004", runWatchmanCheck), 30 * 60 * 1000);
  SCHEDULERS["004"].unref();

  // Operator planning pass shortly after boot (once per process), then daily.
  const planTimer = setTimeout(() => {
    try { planDailyWork(); } catch (err) { console.error("[AgentScheduler] Daily plan failed:", err.message); }
  }, 10000);
  planTimer.unref();
  SCHEDULERS["__plan"] = setInterval(() => {
    try { planDailyWork(); } catch (err) { console.error("[AgentScheduler] Daily plan failed:", err.message); }
  }, 24 * 60 * 60 * 1000);
  SCHEDULERS["__plan"].unref();

  console.log("[AgentScheduler] Started: 001 (hourly), 002 (daily), 004 (30min)");
  // Recovery record for Operator/owner: say exactly what survived. With the
  // local opt-in file, pauses were restored at module load; without it, all
  // schedules are active again after restart.
  logAgentEvent("001", true, PAUSE_PERSIST
    ? `Scheduler (re)started: timers resumed for 001/002/004. Pause state restored from local file: ${Array.from(PAUSED).join(", ") || "none"}.`
    : "Scheduler (re)started: timers resumed for 001/002/004. Pause state is not persisted — all schedules active after restart.", null);
  return { ok: true, running: true, recovered, startedAt: _startedAt, pausePersisted: PAUSE_PERSIST };
}

// Stop all schedulers
function stopSchedulers() {
  for (const [id, timer] of Object.entries(SCHEDULERS)) {
    clearInterval(timer);
    clearTimeout(timer);
    delete SCHEDULERS[id];
  }
  _schedulerRunning = false;
  console.log("[AgentScheduler] Stopped all schedulers");
  logAgentEvent("system", true, "Agent scheduler stopped", null);
  return { ok: true, running: false };
}

// Pause / resume a scheduled agent (001, 002, 004). On-demand agents have no timer to pause.
function pauseAgent(agentId) {
  const agent = getAgentById(agentId);
  if (!agent) return { error: `Unknown agent: ${agentId}` };
  if (!SCHEDULED_AGENTS.includes(agent.id)) {
    return { error: `Agent ${agent.id} is on-demand only — it has no schedule to pause.` };
  }
  PAUSED.add(agent.id);
  persistPauses();
  logAgentEvent(agent.id, true, "Schedule paused by owner", null);
  return { ok: true, agent: agent.id, paused: true };
}

function resumeAgent(agentId) {
  const agent = getAgentById(agentId);
  if (!agent) return { error: `Unknown agent: ${agentId}` };
  if (!SCHEDULED_AGENTS.includes(agent.id)) {
    return { error: `Agent ${agent.id} is on-demand only — it has no schedule to resume.` };
  }
  PAUSED.delete(agent.id);
  persistPauses();
  logAgentEvent(agent.id, true, "Schedule resumed by owner", null);
  return { ok: true, agent: agent.id, paused: false };
}

// Run a specific agent's task manually
async function runAgentManually(agentId) {
  switch (agentId) {
    case "001": return runOperatorHealthCheck();
    case "002": return runIntelBrief();
    case "003": return runWardenCheck();
    case "004": return runWatchmanCheck();
    case "q2": return runSubAgent("q2", "Draft generation", async () => {
      const tools = require("./agentTools");
      return await tools.executeTool("draft_summary", {}, "q2", {});
    });
    case "q3": return runSubAgent("q3", "Explain analysis", async () => {
      const tools = require("./agentTools");
      return await tools.executeTool("explain_status", {}, "q3", {});
    });
    case "p1": return runSubAgent("p1", "Digest generation", async () => {
      const tools = require("./agentTools");
      return await tools.executeTool("digest_summary", {}, "p1", {});
    });
    case "opencode": return runSubAgent("opencode", "Relay task", async () => {
      const tools = require("./agentTools");
      return await tools.executeTool("relay_status", {}, "opencode", {});
    });
    case "support": return runSubAgent("support", "Ticket assist", async () => {
      const tools = require("./agentTools");
      return await tools.executeTool("ticket_triage", {}, "support", {});
    });
    default: return { error: `Unknown agent: ${agentId}` };
  }
}

// Generic sub-agent runner
async function runSubAgent(agentId, taskName, taskFn) {
  beginRun(agentId);
  const started = Date.now();
  try {
    const result = await taskFn();
    // A tool envelope carrying an error is a failure, not a success.
    if (result && result.error) throw new Error(typeof result.error === "string" ? result.error : JSON.stringify(result.error));
    if (result && result.result && typeof result.result === "object" && result.result.error) throw new Error(String(result.result.error));
    const ms = Date.now() - started;
    LAST_SUCCESS[agentId] = new Date().toISOString();
    delete LAST_ERROR[agentId];
    engine.updatePerfMetrics(agentId, true);
    engine.recordTaskDuration(agentId, ms);
    logAgentEvent(agentId, true, `${taskName}: OK`, ms);
    engine.addAgentMemory(agentId, { content: `${taskName} completed`, source: "manual" });
    return { ok: true, result, ms };
  } catch (err) {
    const ms = Date.now() - started;
    engine.updatePerfMetrics(agentId, false);
    engine.recordTaskDuration(agentId, ms);
    logAgentEvent(agentId, false, `${taskName} failed: ${err.message}`, ms);
    return { ok: false, error: err.message, ms };
  } finally {
    endRun(agentId);
  }
}

// Get scheduler status
function agentState(agentId) {
  if (!connector.isAgentConnected(agentId)) return "offline";
  if (IN_FLIGHT[agentId]) return "working";
  if (PAUSED.has(agentId)) return "waiting";
  if (LAST_ERROR[agentId] && (!LAST_SUCCESS[agentId] || LAST_ERROR[agentId].at > LAST_SUCCESS[agentId])) return "failed";
  return "idle";
}

function getSchedulerStatus() {
  const base = (id, interval, scheduled) => ({
    scheduled,
    interval,
    paused: PAUSED.has(id),
    running: !!IN_FLIGHT[id],
    state: agentState(id),
    lastSuccessAt: LAST_SUCCESS[id] || null,
    lastError: LAST_ERROR[id] || null
  });
  return {
    running: _schedulerRunning,
    startedAt: _startedAt,
    pausePersisted: PAUSE_PERSIST,
    scheduledAgents: SCHEDULED_AGENTS.slice(),
    paused: Array.from(PAUSED),
    inFlight: { ...IN_FLIGHT },
    failures: FAILURES.slice(0, 20),
    retryPolicy: retryPolicy(),
    agents: {
      "001": base("001", "60min", !!SCHEDULERS["001"]),
      "002": base("002", "24h (first after 5min)", !!SCHEDULERS["002"]),
      "003": base("003", "on-demand", false),
      "004": base("004", "30min", !!SCHEDULERS["004"])
    }
  };
}

module.exports = {
  startSchedulers,
  stopSchedulers,
  pauseAgent,
  resumeAgent,
  runAgentManually,
  getSchedulerStatus,
  planDailyWork,
  delegateSplit,
  teamSplitParts,
  runScheduledWithRetry,
  runOperatorHealthCheck,
  runIntelBrief,
  runWardenCheck,
  runWatchmanCheck
};