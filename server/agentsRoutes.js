// Agent board routes, ported from the Phase 1 line onto the main server.
//
// These are read-only owner views (roles, jobs, activity, errors, intrusions)
// plus the two intrusion controls. They are mounted from server.js with:
//
//   require("./agentsRoutes")(app, { requireUser, ADMIN_EMAIL });
//
// Nothing here invents activity: every observed value comes from the in-memory
// ring buffers in agentEvents.js / errorFeed.js / intrusions.js, and a missing
// event reads as "No activity yet", never as a fabricated timestamp.

const { getAgents } = require("./agents");
const { getAgentEvents, logAgentEvent } = require("./agentEvents");
const { getErrors } = require("./errorFeed");
const intrusions = require("./intrusions");
const engine = require("./agentEngine");
const connector = require("./agentConnector");

module.exports = function registerAgentRoutes(app, { requireUser, ADMIN_EMAIL }) {
  app.get("/api/admin/agent-roles", requireUser, async (req, res) => {
    if ((req.user.email || "").toLowerCase() !== ADMIN_EMAIL) return res.status(403).json({ error: "Not authorized." });
    const agents = getAgents();
    res.json({ ok: true, agents, count: agents.length, source: "server/agents.js" });
  });

  function buildAgentJobs() {
    const events = getAgentEvents(80);
    const now = Date.now();
    return getAgents().map((a) => {
      const ev = events.find((e) => String(e.agent || "").toLowerCase() === a.id.toLowerCase());
      let status = "idle";
      let lastRun = null;
      let lastResult = "No activity yet";
      let durationMs = null;
      let hasMeasuredActivity = false;
      let lastMeasuredAt = null;
      if (ev) {
        lastRun = ev.at || null;
        lastResult = ev.text || "No activity yet";
        durationMs = Number.isFinite(ev.ms) ? ev.ms : null;
        lastMeasuredAt = ev.at || null;
        hasMeasuredActivity = true;
        const ts = lastRun ? Date.parse(lastRun) : NaN;
        const age = Number.isFinite(ts) ? now - ts : Infinity;
        if (age < 60 * 1000) status = "running";
        else if (age < 24 * 60 * 60 * 1000) status = "done";
        else status = "idle";
      }
      return {
        id: "job-" + a.id + "-" + a.job.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        agent: a.id,
        name: a.name,
        role: a.role,
        job: a.job,
        permissions: a.permissions,
        title: a.job,
        description: a.name + " · " + a.role,
        status,
        lastRun,
        lastResult,
        durationMs,
        lastMeasuredAt,
        hasMeasuredActivity,
        nextRun: a.schedule,
        source: "getAgentEvents(80)"
      };
    });
  }

  app.get("/api/admin/agent-jobs", requireUser, async (req, res) => {
    if ((req.user.email || "").toLowerCase() !== ADMIN_EMAIL) return res.status(403).json({ error: "Not authorized." });
    const jobs = buildAgentJobs();
    res.json({ ok: true, jobs, count: jobs.length, source: "getAgentEvents(80)" });
  });

  app.get("/api/admin/agent-events", requireUser, async (req, res) => {
    if ((req.user.email || "").toLowerCase() !== ADMIN_EMAIL) return res.status(403).json({ error: "Not authorized." });
    const events = getAgentEvents(80);
    res.json({ ok: true, events, count: events.length, source: "getAgentEvents(80)" });
  });

  app.get("/api/admin/errors", requireUser, async (req, res) => {
    if ((req.user.email || "").toLowerCase() !== ADMIN_EMAIL) return res.status(403).json({ error: "Not authorized." });
    const errors = getErrors(200);
    res.json({ ok: true, errors, count: errors.length, source: "server/errorFeed.js" });
  });

  app.get("/api/admin/intrusions", requireUser, async (req, res) => {
    if ((req.user.email || "").toLowerCase() !== ADMIN_EMAIL) return res.status(403).json({ error: "Not authorized." });
    const items = intrusions.getIntrusions(200);
    res.json({
      ok: true,
      intrusions: items,
      count: items.length,
      autoKick: intrusions.getAutoKick(),
      bannedCount: intrusions.getBanned().length,
      source: "server/intrusions.js"
    });
  });

  app.post("/api/admin/intrusions/:id/kick", requireUser, async (req, res) => {
    if ((req.user.email || "").toLowerCase() !== ADMIN_EMAIL) return res.status(403).json({ error: "Not authorized." });
    const entry = intrusions.kickIntrusion(req.params.id);
    if (!entry) return res.status(404).json({ error: "Unknown intrusion." });
    logAgentEvent("004", true, `KICK: ${entry.user} · ${entry.ip} · ${entry.route} (${entry.reason})`);
    res.json({ ok: true, entry, bannedCount: intrusions.getBanned().length });
  });

  app.post("/api/admin/intrusions/auto-kick", requireUser, async (req, res) => {
    if ((req.user.email || "").toLowerCase() !== ADMIN_EMAIL) return res.status(403).json({ error: "Not authorized." });
    const enabled = intrusions.setAutoKick(req.body?.enabled === true || req.body?.enabled === "true");
    logAgentEvent("004", true, "Auto-kick " + (enabled ? "ON" : "OFF"));
    res.json({ ok: true, autoKick: enabled });
  });

  // --- Agent Engine endpoints (real data, not fake) ---

  app.get("/api/admin/engine/status", requireUser, async (req, res) => {
    if ((req.user.email || "").toLowerCase() !== ADMIN_EMAIL) return res.status(403).json({ error: "Not authorized." });
    const status = engine.getEngineStatus();
    const connStatus = connector.getAgentConnectionStatus();
    const perf = engine.getPerfMetrics();
    res.json({ ok: true, engine: status, agents: connStatus, perf, source: "agentEngine" });
  });

  app.get("/api/admin/engine/tasks", requireUser, async (req, res) => {
    if ((req.user.email || "").toLowerCase() !== ADMIN_EMAIL) return res.status(403).json({ error: "Not authorized." });
    const queue = engine.getTaskQueue();
    const history = engine.getTaskHistory(Number(req.query.limit) || 50);
    res.json({ ok: true, queue, history, source: "agentEngine" });
  });

  app.get("/api/admin/engine/audit", requireUser, async (req, res) => {
    if ((req.user.email || "").toLowerCase() !== ADMIN_EMAIL) return res.status(403).json({ error: "Not authorized." });
    const log = engine.getAuditLog(Number(req.query.limit) || 50);
    res.json({ ok: true, audit: log, source: "agentEngine" });
  });

  app.get("/api/admin/engine/memory", requireUser, async (req, res) => {
    if ((req.user.email || "").toLowerCase() !== ADMIN_EMAIL) return res.status(403).json({ error: "Not authorized." });
    const shared = engine.getSharedMemory(Number(req.query.limit) || 50);
    const agentId = req.query.agent;
    const agentMem = agentId ? engine.getAgentMemory(agentId) : null;
    res.json({ ok: true, shared, agentMemory: agentMem, source: "agentEngine" });
  });

  app.get("/api/admin/engine/perf", requireUser, async (req, res) => {
    if ((req.user.email || "").toLowerCase() !== ADMIN_EMAIL) return res.status(403).json({ error: "Not authorized." });
    const perf = engine.getPerfMetrics();
    res.json({ ok: true, perf, source: "agentEngine" });
  });

  app.post("/api/admin/engine/delegate", requireUser, async (req, res) => {
    if ((req.user.email || "").toLowerCase() !== ADMIN_EMAIL) return res.status(403).json({ error: "Not authorized." });
    const { from, to, task } = req.body || {};
    if (!from || !to || !task) return res.status(400).json({ error: "Missing from/to/task." });
    const result = engine.delegateTask(from, to, task);
    if (result.error) return res.status(400).json(result);
    res.json({ ok: true, ...result });
  });
};
