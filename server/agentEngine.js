// Vertex Agent Engine — shared brain for all four agents.
//
// Provides:
//   - Shared memory (knowledge base)
//   - Individual agent memory
//   - Task queue (create, assign, complete, fail)
//   - Agent delegation (controlled handoff)
//   - Verification engine (validate tool results)
//   - Permission guardian (enforce boundaries)
//   - Audit history (immutable task log)
//   - Performance monitoring (latency, success/fail rates)
//   - Failure recovery (retry, fallback)
//
// All state is in-memory with optional local persistence.
// No production database writes.

const fs = require("fs");
const path = require("path");
const { logAgentEvent } = require("./agentEvents");
const { getAgentById } = require("./agents");

// === SHARED MEMORY ===
const SHARED_MEMORY = [];
const MAX_SHARED_MEMORY = 500;

// === INDIVIDUAL AGENT MEMORY ===
const AGENT_MEMORY = {};

// === TASK QUEUE ===
const TASK_QUEUE = [];
const TASK_HISTORY = [];
const MAX_TASK_HISTORY = 1000;

// === AUDIT HISTORY ===
const AUDIT_LOG = [];
const MAX_AUDIT = 500;

// === PERFORMANCE METRICS ===
const PERF_METRICS = {};

// === PERSISTENCE ===
const PERSIST_LOCAL = process.env.AGENT_EVENTS_PERSIST === "local";
const PERSIST_FILE = path.join(__dirname, ".agent-engine.local.json");

// Load persisted state
if (PERSIST_LOCAL) {
  try {
    if (fs.existsSync(PERSIST_FILE)) {
      const raw = JSON.parse(fs.readFileSync(PERSIST_FILE, "utf8"));
      if (raw.sharedMemory) SHARED_MEMORY.push(...raw.sharedMemory.slice(-MAX_SHARED_MEMORY));
      if (raw.taskHistory) TASK_HISTORY.push(...raw.taskHistory.slice(-MAX_TASK_HISTORY));
      if (raw.auditLog) AUDIT_LOG.push(...raw.auditLog.slice(-MAX_AUDIT));
      if (raw.agentMemory) Object.assign(AGENT_MEMORY, raw.agentMemory);
      if (raw.perfMetrics) Object.assign(PERF_METRICS, raw.perfMetrics);
      console.log(`[AgentEngine] Loaded persisted state: ${SHARED_MEMORY.length} memories, ${TASK_HISTORY.length} tasks`);
    }
  } catch (err) {
    console.error("[AgentEngine] Could not load persisted state:", err.message);
  }
}

function persistState() {
  if (!PERSIST_LOCAL) return;
  try {
    fs.writeFileSync(PERSIST_FILE, JSON.stringify({
      sharedMemory: SHARED_MEMORY,
      taskHistory: TASK_HISTORY,
      auditLog: AUDIT_LOG,
      agentMemory: AGENT_MEMORY,
      perfMetrics: PERF_METRICS
    }), { mode: 0o600 });
  } catch (err) {
    console.error("[AgentEngine] Could not persist state:", err.message);
  }
}

// === DATABASE PERSISTENCE (P1, opt-in) ===
// Activated only when server.js calls configurePersistence() (env
// AGENT_PERSISTENCE=db). Until the draft SQL (supabase/agent_persistence.sql)
// is applied to a database, RPCs fail soft: hydration returns empty and
// write-through errors are logged, never thrown into agent work.
let DB = null;

async function dbCall(fn, args) {
  if (!DB) return null;
  try {
    const r = await fetch(`${DB.url}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { apikey: DB.anonKey, Authorization: `Bearer ${DB.anonKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...(args || {}), p_secret: DB.secret }),
      signal: AbortSignal.timeout(8000)
    });
    if (!r.ok) {
      console.error(`[AgentEngine] RPC ${fn} failed:`, r.status);
      return null;
    }
    return await r.json().catch(() => null);
  } catch (err) {
    console.error(`[AgentEngine] RPC ${fn} error:`, err.message);
    return null;
  }
}

function dbWrite(fn, args) {
  if (DB) dbCall(fn, args).catch(() => {});
}

async function hydrateFromDb() {
  const counts = { memory: 0, tasks: 0, audit: 0 };
  const memories = await dbCall("agent_memory_list", { p_scope: null, p_agent_id: null, p_limit: 500 });
  if (Array.isArray(memories)) {
    const have = new Set(SHARED_MEMORY.map((m) => m.id));
    const mine = new Set();
    for (const id of Object.keys(AGENT_MEMORY)) for (const m of AGENT_MEMORY[id]) mine.add(m.id);
    const rows = memories.slice().reverse(); // oldest first for append order
    for (const row of rows) {
      const mem = { id: row.id, at: row.created_at, source: row.source, confidence: Number(row.confidence) || 0.5, content: row.content, tags: row.tags || [], verified: !!row.verified };
      if (row.scope === "agent" && row.agent_id) {
        if (mine.has(row.id)) continue;
        if (!AGENT_MEMORY[row.agent_id]) AGENT_MEMORY[row.agent_id] = [];
        AGENT_MEMORY[row.agent_id].push(mem);
        counts.memory += 1;
      } else if (!have.has(row.id)) {
        SHARED_MEMORY.push(mem);
        counts.memory += 1;
      }
    }
    if (SHARED_MEMORY.length > MAX_SHARED_MEMORY) SHARED_MEMORY.splice(0, SHARED_MEMORY.length - MAX_SHARED_MEMORY);
  }
  const tasks = await dbCall("agent_task_list", { p_status: null, p_limit: 500 });
  if (Array.isArray(tasks)) {
    const have = new Set([...TASK_QUEUE, ...TASK_HISTORY].map((t) => t.id));
    for (const row of tasks.slice().reverse()) {
      if (have.has(row.id)) continue;
      const t = { id: row.id, createdAt: row.created_at, status: row.status, assignedTo: row.assigned_to, createdBy: row.created_by, title: row.title, description: row.description, priority: row.priority, result: row.result_summary || null, completedAt: row.completed_at, failedAt: null, error: null, retries: 0, maxRetries: 2 };
      if (row.status === "completed" || row.status === "failed") TASK_HISTORY.push(t);
      else TASK_QUEUE.push(t);
      counts.tasks += 1;
    }
  }
  const audit = await dbCall("agent_audit_list", { p_limit: 500 });
  if (Array.isArray(audit)) {
    const have = new Set(AUDIT_LOG.map((a) => a.id));
    for (const row of audit.slice().reverse()) {
      if (have.has(row.id)) continue;
      AUDIT_LOG.push({ id: row.id, at: row.created_at, action: row.action, actor: row.actor, detail: row.detail, ...(row.meta && typeof row.meta === "object" ? row.meta : {}) });
      counts.audit += 1;
    }
    if (AUDIT_LOG.length > MAX_AUDIT) AUDIT_LOG.splice(0, AUDIT_LOG.length - MAX_AUDIT);
  }
  console.log(`[AgentEngine] Hydrated from database: ${counts.memory} memories, ${counts.tasks} tasks, ${counts.audit} audit entries`);
  return counts;
}

function configurePersistence(cfg) {
  if (!cfg || !cfg.url || !cfg.anonKey || !cfg.secret) return { ok: false, error: "url/anonKey/secret required" };
  DB = { url: String(cfg.url).replace(/\/+$/, ""), anonKey: cfg.anonKey, secret: cfg.secret };
  return hydrateFromDb().then((counts) => ({ ok: true, counts }));
}

function dbUpsertTask(t) {
  if (!DB || !t) return;
  dbWrite("agent_task_upsert", {
    p_id: t.id, p_title: t.title, p_description: t.description || "", p_status: t.status,
    p_priority: t.priority || "normal", p_created_by: t.createdBy || "system",
    p_assigned_to: t.assignedTo || null,
    p_result_summary: t.result ? (typeof t.result === "string" ? t.result.slice(0, 1000) : JSON.stringify(t.result).slice(0, 1000)) : (t.error ? String(t.error).slice(0, 1000) : null)
  });
}

// === SHARED MEMORY API ===

function addSharedMemory(entry) {
  const mem = {
    id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    at: new Date().toISOString(),
    source: entry.source || "unknown",
    confidence: entry.confidence || 0.5,
    content: String(entry.content || "").slice(0, 2000),
    tags: entry.tags || [],
    verified: entry.verified || false
  };
  SHARED_MEMORY.push(mem);
  if (SHARED_MEMORY.length > MAX_SHARED_MEMORY) {
    SHARED_MEMORY.splice(0, SHARED_MEMORY.length - MAX_SHARED_MEMORY);
  }
  persistState();
  dbWrite("agent_memory_append", { p_id: mem.id, p_scope: "shared", p_agent_id: null, p_source: mem.source, p_content: mem.content, p_tags: mem.tags, p_confidence: mem.confidence, p_verified: mem.verified });
  return mem;
}

function searchSharedMemory(query, limit = 10) {
  const q = String(query || "").toLowerCase();
  const results = SHARED_MEMORY.filter((m) =>
    m.content.toLowerCase().includes(q) || m.tags.some((t) => t.toLowerCase().includes(q))
  );
  return results.slice(-limit).reverse();
}

function getSharedMemory(limit = 50) {
  return SHARED_MEMORY.slice(-limit).reverse();
}

// === INDIVIDUAL AGENT MEMORY API ===

function getAgentMemory(agentId) {
  if (!AGENT_MEMORY[agentId]) {
    AGENT_MEMORY[agentId] = [];
  }
  return AGENT_MEMORY[agentId];
}

function addAgentMemory(agentId, entry) {
  if (!AGENT_MEMORY[agentId]) {
    AGENT_MEMORY[agentId] = [];
  }
  const mem = {
    id: `amem-${agentId}-${Date.now()}`,
    at: new Date().toISOString(),
    content: String(entry.content || "").slice(0, 2000),
    source: entry.source || "self",
    verified: entry.verified || false
  };
  AGENT_MEMORY[agentId].push(mem);
  if (AGENT_MEMORY[agentId].length > 100) {
    AGENT_MEMORY[agentId].splice(0, AGENT_MEMORY[agentId].length - 100);
  }
  persistState();
  dbWrite("agent_memory_append", { p_id: mem.id, p_scope: "agent", p_agent_id: agentId, p_source: mem.source, p_content: mem.content, p_tags: [], p_confidence: 0.5, p_verified: mem.verified });
  return mem;
}

// === TASK QUEUE API ===

function createTask(task) {
  const t = {
    id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
    status: "pending",
    assignedTo: task.assignedTo || null,
    createdBy: task.createdBy || "system",
    title: String(task.title || "").slice(0, 200),
    description: String(task.description || "").slice(0, 1000),
    priority: task.priority || "normal",
    result: null,
    completedAt: null,
    failedAt: null,
    error: null,
    retries: 0,
    maxRetries: task.maxRetries || 2
  };
  TASK_QUEUE.push(t);
  dbUpsertTask(t);
  logAudit("task_created", t.createdBy, `Task "${t.title}" created for ${t.assignedTo || "unassigned"}`);
  logAgentEvent(t.createdBy, true, `Created task: ${t.title}`, null);
  return t;
}

function assignTask(taskId, agentId) {
  const task = TASK_QUEUE.find((t) => t.id === taskId);
  if (!task) return { error: "Task not found" };
  if (task.status !== "pending") return { error: `Task is ${task.status}, cannot assign` };
  const agent = getAgentById(agentId);
  if (!agent) return { error: `Unknown agent: ${agentId}` };
  task.assignedTo = agentId;
  task.status = "assigned";
  task.assignedAt = new Date().toISOString();
  dbUpsertTask(task);
  logAudit("task_assigned", "system", `Task "${task.title}" assigned to ${agentId}`);
  logAgentEvent(agentId, true, `Task assigned: ${task.title}`, null);
  return { ok: true, task };
}

function completeTask(taskId, result) {
  const task = TASK_QUEUE.find((t) => t.id === taskId);
  if (!task) return { error: "Task not found" };
  if (task.status !== "assigned" && task.status !== "in_progress") return { error: `Task is ${task.status}, cannot complete` };
  task.status = "completed";
  task.result = result || null;
  task.completedAt = new Date().toISOString();
  // Move to history
  TASK_HISTORY.push({ ...task });
  if (TASK_HISTORY.length > MAX_TASK_HISTORY) {
    TASK_HISTORY.splice(0, TASK_HISTORY.length - MAX_TASK_HISTORY);
  }
  // Remove from queue
  const idx = TASK_QUEUE.indexOf(task);
  if (idx >= 0) TASK_QUEUE.splice(idx, 1);
  logAudit("task_completed", task.assignedTo, `Task "${task.title}" completed`);
  logAgentEvent(task.assignedTo, true, `Task completed: ${task.title}`, null);
  updatePerfMetrics(task.assignedTo, true);
  persistState();
  dbUpsertTask(task);
  return { ok: true, task };
}

function failTask(taskId, error) {
  const task = TASK_QUEUE.find((t) => t.id === taskId);
  if (!task) return { error: "Task not found" };
  task.retries += 1;
  if (task.retries < task.maxRetries) {
    task.status = "pending"; // Retry
    task.assignedTo = null;
    logAudit("task_retry", task.assignedTo || "system", `Task "${task.title}" failed, retrying (${task.retries}/${task.maxRetries})`);
    logAgentEvent(task.assignedTo || "system", false, `Task failed, retrying: ${task.title}`, null);
  } else {
    task.status = "failed";
    task.error = String(error || "Unknown error").slice(0, 500);
    task.failedAt = new Date().toISOString();
    TASK_HISTORY.push({ ...task });
    if (TASK_HISTORY.length > MAX_TASK_HISTORY) {
      TASK_HISTORY.splice(0, TASK_HISTORY.length - MAX_TASK_HISTORY);
    }
    const idx = TASK_QUEUE.indexOf(task);
    if (idx >= 0) TASK_QUEUE.splice(idx, 1);
    logAudit("task_failed", task.assignedTo || "system", `Task "${task.title}" failed permanently: ${task.error}`);
    logAgentEvent(task.assignedTo || "system", false, `Task failed: ${task.title}`, null);
    updatePerfMetrics(task.assignedTo || "system", false);
  }
  persistState();
  dbUpsertTask(task);
  return { ok: true, task, willRetry: task.status === "pending" };
}

function getTaskQueue() {
  return TASK_QUEUE.map((t) => ({ ...t }));
}

function getTaskHistory(limit = 50) {
  return TASK_HISTORY.slice(-limit).reverse().map((t) => ({ ...t }));
}

// === AGENT DELEGATION ===

function delegateTask(fromAgent, toAgent, task) {
  const from = getAgentById(fromAgent);
  const to = getAgentById(toAgent);
  if (!from) return { error: `Unknown source agent: ${fromAgent}` };
  if (!to) return { error: `Unknown target agent: ${toAgent}` };
  // Permission check: from agent must have "read" permission to delegate
  if (!from.permissions.includes("read")) {
    return { error: `Agent ${fromAgent} cannot delegate (no read permission)` };
  }
  const t = createTask({
    ...task,
    createdBy: fromAgent,
    assignedTo: toAgent
  });
  assignTask(t.id, toAgent);
  logAudit("delegation", fromAgent, `Delegated to ${toAgent}: ${t.title}`, {
    from: fromAgent,
    to: toAgent,
    taskId: t.id,
    title: t.title
  });
  logAgentEvent(fromAgent, true, `Delegated to ${toAgent}: ${t.title}`, null);
  return { ok: true, task: t };
}

// Structured list of recorded delegations (newest first) with live task state.
function getDelegations(limit = 30) {
  const n = Math.max(1, Math.min(MAX_AUDIT, Number(limit) || 30));
  const allTasks = [...TASK_QUEUE, ...TASK_HISTORY];
  return AUDIT_LOG
    .filter((e) => e.action === "delegation" && e.from && e.to)
    .slice(-n)
    .reverse()
    .map((e) => {
      const task = allTasks.find((t) => t.id === e.taskId);
      return {
        id: e.id,
        at: e.at,
        from: e.from,
        to: e.to,
        taskId: e.taskId || null,
        title: e.title || (task && task.title) || "",
        status: task ? task.status : "unknown"
      };
    });
}

// === VERIFICATION ENGINE ===

function verifyResult(result, checks) {
  const issues = [];
  if (!result) {
    issues.push("Result is null/undefined");
    return { valid: false, issues };
  }
  for (const check of (checks || [])) {
    if (check.type === "not_empty") {
      if (!result[check.field] || String(result[check.field]).trim() === "") {
        issues.push(`Field "${check.field}" is empty`);
      }
    }
    if (check.type === "min_length") {
      if (String(result[check.field] || "").length < check.min) {
        issues.push(`Field "${check.field}" is shorter than ${check.min} chars`);
      }
    }
    if (check.type === "is_boolean") {
      if (typeof result[check.field] !== "boolean") {
        issues.push(`Field "${check.field}" is not boolean`);
      }
    }
  }
  return { valid: issues.length === 0, issues };
}

// === PERMISSION GUARDIAN ===

function checkPermission(agentId, action) {
  const agent = getAgentById(agentId);
  if (!agent) return { allowed: false, reason: "Unknown agent" };
  // Sensitive actions require specific permissions
  const sensitiveActions = {
    "kick": ["kick", "ban"],
    "ban": ["kick", "ban"],
    "switch_provider": ["switch_provider"],
    "mark_paid": ["read"], // Requires admin email gate (handled at API level)
    "adjust_credits": ["read"],
    "deploy": [], // Never allowed for agents
    "sql": [], // Never allowed for agents
    "payment": [] // Never allowed for agents
  };
  if (sensitiveActions[action] === undefined) {
    // Unknown action — deny by default
    return { allowed: false, reason: `Unknown action: ${action}` };
  }
  const required = sensitiveActions[action];
  if (required.length === 0) {
    return { allowed: false, reason: `Action "${action}" is never allowed for agents` };
  }
  const hasAll = required.every((p) => agent.permissions.includes(p));
  return { allowed: hasAll, reason: hasAll ? "OK" : `Missing permissions: ${required.filter((p) => !agent.permissions.includes(p)).join(", ")}` };
}

// === AUDIT HISTORY ===

function logAudit(action, actor, detail, meta) {
  const entry = {
    id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    at: new Date().toISOString(),
    action: String(action).slice(0, 80),
    actor: String(actor || "system").slice(0, 80),
    detail: String(detail || "").slice(0, 500)
  };
  if (meta && typeof meta === "object") {
    for (const key of Object.keys(meta)) {
      if (!(key in entry)) entry[key] = meta[key];
    }
  }
  AUDIT_LOG.push(entry);
  if (AUDIT_LOG.length > MAX_AUDIT) {
    AUDIT_LOG.splice(0, AUDIT_LOG.length - MAX_AUDIT);
  }
  persistState();
  dbWrite("agent_audit_append", { p_id: entry.id, p_action: entry.action, p_actor: entry.actor, p_detail: entry.detail, p_meta: meta && typeof meta === "object" ? meta : {} });
  return entry;
}

function getAuditLog(limit = 50) {
  return AUDIT_LOG.slice(-limit).reverse().map((e) => ({ ...e }));
}

// === PERFORMANCE MONITORING ===

function updatePerfMetrics(agentId, success) {
  if (!PERF_METRICS[agentId]) {
    PERF_METRICS[agentId] = { tasks: 0, successes: 0, failures: 0, totalMs: 0, avgMs: 0 };
  }
  const m = PERF_METRICS[agentId];
  m.tasks += 1;
  if (success) m.successes += 1;
  else m.failures += 1;
  m.successRate = m.tasks > 0 ? Math.round((m.successes / m.tasks) * 100) : 0;
}

function recordTaskDuration(agentId, durationMs) {
  if (!PERF_METRICS[agentId]) {
    PERF_METRICS[agentId] = { tasks: 0, successes: 0, failures: 0, totalMs: 0, avgMs: 0 };
  }
  const m = PERF_METRICS[agentId];
  m.totalMs += durationMs;
  m.avgMs = m.tasks > 0 ? Math.round(m.totalMs / m.tasks) : 0;
}

function getPerfMetrics() {
  return JSON.parse(JSON.stringify(PERF_METRICS));
}

// === FAILURE RECOVERY ===

function recoverFailedTasks() {
  const failed = TASK_HISTORY.filter((t) => t.status === "failed");
  const recovered = [];
  for (const t of failed) {
    if (t.retries < t.maxRetries) {
      // Re-queue for retry
      const newTask = createTask({
        title: t.title,
        description: t.description,
        assignedTo: t.assignedTo,
        createdBy: t.createdBy,
        priority: t.priority,
        maxRetries: t.maxRetries
      });
      newTask.retries = t.retries;
      recovered.push(newTask);
    }
  }
  if (recovered.length > 0) {
    logAudit("recovery", "system", `Recovered ${recovered.length} failed tasks`);
  }
  return recovered;
}

// === ENGINE STATUS ===

function getEngineStatus() {
  return {
    sharedMemory: SHARED_MEMORY.length,
    taskQueue: TASK_QUEUE.length,
    taskHistory: TASK_HISTORY.length,
    auditLog: AUDIT_LOG.length,
    agentMemory: Object.keys(AGENT_MEMORY).length,
    perfMetrics: Object.keys(PERF_METRICS).length,
    timestamp: new Date().toISOString()
  };
}

// Memory consolidation (Elite upgrade): dedupe repeated entries keeping the
// newest, per agent and in shared memory. Returns removal counts so callers
// (Operator's daily plan) can report honestly instead of claiming cleanup.
function consolidateMemories() {
  let agentRemoved = 0;
  for (const id of Object.keys(AGENT_MEMORY)) {
    const seen = new Set();
    const kept = [];
    const arr = AGENT_MEMORY[id];
    for (let i = arr.length - 1; i >= 0; i -= 1) {
      const key = String(arr[i].content || "");
      if (seen.has(key)) { agentRemoved += 1; continue; }
      seen.add(key);
      kept.unshift(arr[i]);
    }
    AGENT_MEMORY[id] = kept;
  }
  let sharedRemoved = 0;
  {
    const seen = new Set();
    const kept = [];
    for (let i = SHARED_MEMORY.length - 1; i >= 0; i -= 1) {
      const key = `${SHARED_MEMORY[i].source || ""}|${SHARED_MEMORY[i].content || ""}`;
      if (seen.has(key)) { sharedRemoved += 1; continue; }
      seen.add(key);
      kept.unshift(SHARED_MEMORY[i]);
    }
    SHARED_MEMORY.length = 0;
    SHARED_MEMORY.push(...kept);
  }
  persistState();
  return { agentRemoved, sharedRemoved };
}

module.exports = {
  configurePersistence,
  // Shared memory
  addSharedMemory,
  searchSharedMemory,
  getSharedMemory,
  consolidateMemories,
  // Agent memory
  getAgentMemory,
  addAgentMemory,
  // Task queue
  createTask,
  assignTask,
  completeTask,
  failTask,
  getTaskQueue,
  getTaskHistory,
  // Delegation
  delegateTask,
  getDelegations,
  // Verification
  verifyResult,
  // Permission guardian
  checkPermission,
  // Audit
  logAudit,
  getAuditLog,
  // Performance
  updatePerfMetrics,
  recordTaskDuration,
  getPerfMetrics,
  // Recovery
  recoverFailedTasks,
  // Status
  getEngineStatus,
  // Constants
  MAX_SHARED_MEMORY,
  MAX_TASK_HISTORY,
  MAX_AUDIT
};