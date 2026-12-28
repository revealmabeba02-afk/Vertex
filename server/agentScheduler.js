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
const PAUSED = new Set();
const IN_FLIGHT = {};
const SCHEDULED_AGENTS = ["001", "002", "004"];
let _schedulerRunning = false;

function canScheduledRun(agentId) {
  return _schedulerRunning && !PAUSED.has(agentId) && connector.isAgentConnected(agentId);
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
    logAgentEvent(agentId, true, `${taskName}: ${JSON.stringify(result).slice(0, 200)}`, ms);
    engine.addAgentMemory(agentId, { content: `${taskName} completed: ${JSON.stringify(result).slice(0, 500)}`, source: "scheduler" });
    return { ok: true, result, ms };
  } catch (err) {
    const ms = Date.now() - started;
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

    // Store the brief in shared memory
    if (brief) {
      engine.addSharedMemory({
        content: brief,
        source: "002",
        tags: ["intel", "brief", "daily"],
        confidence: 0.8,
        verified: false
      });
    }

    return { research: research.result, growth: growth.result, brief: brief || "No AI available" };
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

// Start all schedulers
function startSchedulers() {
  if (_schedulerRunning) return { ok: true, running: true };
  _schedulerRunning = true;

  // 001 Operator: hourly (every 60 min)
  SCHEDULERS["001"] = setInterval(() => {
    if (!canScheduledRun("001")) return;
    runOperatorHealthCheck().catch((err) => console.error("001 scheduler error:", err.message));
  }, 60 * 60 * 1000);
  SCHEDULERS["001"].unref();

  // 002 Intel: daily (every 24 hours, but first run after 5 min)
  SCHEDULERS["002"] = setTimeout(() => {
    if (canScheduledRun("002")) runIntelBrief().catch((err) => console.error("002 scheduler error:", err.message));
    SCHEDULERS["002"] = setInterval(() => {
      if (!canScheduledRun("002")) return;
      runIntelBrief().catch((err) => console.error("002 scheduler error:", err.message));
    }, 24 * 60 * 60 * 1000);
    SCHEDULERS["002"].unref();
  }, 5 * 60 * 1000);
  SCHEDULERS["002"].unref();

  // 003 Warden: on-demand (triggered by failures, no automatic schedule)
  // 004 Watchman: every 30 min during market hours
  SCHEDULERS["004"] = setInterval(() => {
    if (!canScheduledRun("004")) return;
    runWatchmanCheck().catch((err) => console.error("004 scheduler error:", err.message));
  }, 30 * 60 * 1000);
  SCHEDULERS["004"].unref();

  console.log("[AgentScheduler] Started: 001 (hourly), 002 (daily), 004 (30min)");
  logAgentEvent("system", true, "Agent scheduler started", null);
  return { ok: true, running: true };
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
      return await tools.executeTool("agent_status", {}, "q2", {});
    });
    case "q3": return runSubAgent("q3", "Explain analysis", async () => {
      const tools = require("./agentTools");
      return await tools.executeTool("agent_status", {}, "q3", {});
    });
    case "p1": return runSubAgent("p1", "Digest generation", async () => {
      const tools = require("./agentTools");
      return await tools.executeTool("agent_status", {}, "p1", {});
    });
    case "opencode": return runSubAgent("opencode", "Relay task", async () => {
      const tools = require("./agentTools");
      return await tools.executeTool("agent_status", {}, "opencode", {});
    });
    case "support": return runSubAgent("support", "Ticket assist", async () => {
      const tools = require("./agentTools");
      return await tools.executeTool("agent_status", {}, "support", {});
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
    const ms = Date.now() - started;
    logAgentEvent(agentId, true, `${taskName}: OK`, ms);
    engine.addAgentMemory(agentId, { content: `${taskName} completed`, source: "manual" });
    return { ok: true, result, ms };
  } catch (err) {
    const ms = Date.now() - started;
    logAgentEvent(agentId, false, `${taskName} failed: ${err.message}`, ms);
    return { ok: false, error: err.message, ms };
  } finally {
    endRun(agentId);
  }
}

// Get scheduler status
function getSchedulerStatus() {
  return {
    running: _schedulerRunning,
    scheduledAgents: SCHEDULED_AGENTS.slice(),
    paused: Array.from(PAUSED),
    inFlight: { ...IN_FLIGHT },
    agents: {
      "001": { scheduled: !!SCHEDULERS["001"], interval: "60min", paused: PAUSED.has("001"), running: !!IN_FLIGHT["001"] },
      "002": { scheduled: !!SCHEDULERS["002"], interval: "24h (first after 5min)", paused: PAUSED.has("002"), running: !!IN_FLIGHT["002"] },
      "003": { scheduled: false, interval: "on-demand", paused: false, running: !!IN_FLIGHT["003"] },
      "004": { scheduled: !!SCHEDULERS["004"], interval: "30min", paused: PAUSED.has("004"), running: !!IN_FLIGHT["004"] }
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
  runOperatorHealthCheck,
  runIntelBrief,
  runWardenCheck,
  runWatchmanCheck
};