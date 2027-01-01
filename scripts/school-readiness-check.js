#!/usr/bin/env node
// School-hours readiness sentinel for Vertex.
// Read-only: performs public HTTP checks and local backup/task inspection.
// Never prints or reads secret values. Writes JSON + Markdown reports under
// C:\Users\respo\Vertex-Backups\readiness.

"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const PROD = (process.env.VERTEX_PROD_URL || "https://vertex-9s4c.onrender.com").replace(/\/+$/, "");
const STAGING = (process.env.VERTEX_STAGING_URL || "http://127.0.0.1:8778").replace(/\/+$/, "");
const REPORT_DIR = process.env.VERTEX_READINESS_DIR || "C:\\Users\\respo\\Vertex-Backups\\readiness";

const checks = [];
function record(id, label, status, detail, extra = {}) {
  checks.push({ id, label, status, detail, ...extra });
  const icon = status === "pass" ? "PASS" : status === "warn" ? "WARN" : "FAIL";
  console.log(`${icon}  ${label} — ${detail}`);
}

async function getJson(url, options = {}) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(25000) });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 300) }; }
  return { status: res.status, body, headers: res.headers };
}

async function getText(url, options = {}) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(25000), redirect: "manual" });
  const text = await res.text().catch(() => "");
  return { status: res.status, location: res.headers.get("location"), text };
}

function latestBackup() {
  const root = "C:\\Users\\respo\\Vertex-Backups";
  try {
    const dirs = fs.readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith("Vertex-Reconcile_"))
      .map((d) => ({ name: d.name, full: path.join(root, d.name), mtime: fs.statSync(path.join(root, d.name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    return dirs[0] || null;
  } catch {
    return null;
  }
}

function taskState(name) {
  try {
    const out = execFileSync("schtasks", ["/query", "/tn", name, "/fo", "LIST"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const m = out.match(/Status:\s*(.+)/i);
    return m ? m[1].trim() : "registered";
  } catch {
    return "missing";
  }
}

(async () => {
  const startedAt = new Date().toISOString();

  // 1. Production health.
  try {
    const h = await getJson(`${PROD}/api/health`);
    if (h.status === 200 && h.body?.ok === true) {
      record("prod-health", "Production health", "pass", `commit ${h.body.commit || "unknown"}; accounts=${h.body.accounts}; credits=${h.body.credits}`, { commit: h.body.commit });
    } else {
      record("prod-health", "Production health", "fail", `HTTP ${h.status}, ok=${h.body?.ok}`);
    }
  } catch (e) {
    record("prod-health", "Production health", "fail", e.message);
  }

  // 2. Public status page API.
  try {
    const s = await getJson(`${PROD}/api/status`);
    const names = Array.isArray(s.body?.checks) ? s.body.checks.map((c) => `${c.name}=${c.ok}`).join(", ") : "no checks";
    record("prod-status", "Production status checks", s.body?.allOk ? "pass" : "warn", names, { checks: s.body?.checks || [] });
  } catch (e) {
    record("prod-status", "Production status checks", "warn", e.message);
  }

  // 3. Customer pages. A 302 to "/" is the unknown-URL catch-all, not a live
  // page: report it honestly instead of counting it as a healthy route.
  const pages = ["/", "/login", "/signup", "/app", "/support", "/terms", "/privacy", "/pay", "/status", "/manifest.webmanifest", "/sitemap.xml"];
  for (const p of pages) {
    try {
      const r = await getText(`${PROD}${p}`);
      if (r.status >= 200 && r.status < 300) {
        record(`page${p}`, `Page ${p}`, "pass", `HTTP ${r.status}`);
      } else if (r.status >= 300 && r.status < 400 && (r.location || "").endsWith("/")) {
        record(`page${p}`, `Page ${p}`, "warn", `HTTP ${r.status} → / (route not deployed on production yet)`);
      } else {
        record(`page${p}`, `Page ${p}`, "fail", `HTTP ${r.status}`);
      }
    } catch (e) {
      record(`page${p}`, `Page ${p}`, "fail", e.message);
    }
  }

  // 4. Auth gate must recognize Bearer and reach Supabase.
  try {
    const r = await getJson(`${PROD}/api/credits/balance`, { headers: { Authorization: "Bearer dummy.readiness.token" } });
    const msg = String(r.body?.error || "");
    if (r.status === 401 && /session has expired/i.test(msg)) {
      record("auth-gate", "Bearer auth gate", "pass", "Dummy token reached Supabase validation.");
    } else if (/Please log in to scan charts/i.test(msg)) {
      record("auth-gate", "Bearer auth gate", "fail", "Old double-escaped Bearer regex is deployed.");
    } else {
      record("auth-gate", "Bearer auth gate", "warn", `Unexpected ${r.status}: ${msg.slice(0, 120)}`);
    }
  } catch (e) {
    record("auth-gate", "Bearer auth gate", "fail", e.message);
  }

  // 5. PayPal config and branded links.
  try {
    const cfgText = await getText(`${PROD}/config.js`);
    const json = JSON.parse(cfgText.text.replace(/^window\.APP_CONFIG\s*=\s*/, "").replace(/;\s*$/, ""));
    const links = json.paypalCheckout || {};
    const linkCount = Object.values(links).filter(Boolean).length;
    if (json.paypalEnabled && json.paypalPrimary && linkCount >= 2) {
      record("paypal-config", "PayPal configuration", "pass", `PayPal-only enabled; ${linkCount} branded links; handle=${json.paypalHandle || "PayPal.Me fallback"}`);
    } else {
      record("paypal-config", "PayPal configuration", "warn", `enabled=${json.paypalEnabled}; primary=${json.paypalPrimary}; links=${linkCount}`);
    }
  } catch (e) {
    record("paypal-config", "PayPal configuration", "warn", e.message);
  }

  // 6. Social redirects.
  for (const platform of ["tiktok", "instagram", "youtube", "facebook"]) {
    try {
      const r = await getText(`${PROD}/go/${platform}`);
      if ([301, 302, 303, 307, 308].includes(r.status) && /^https:\/\//.test(r.location || "")) {
        record(`social-${platform}`, `Social ${platform}`, "pass", `Redirects to ${new URL(r.location).host}`);
      } else {
        record(`social-${platform}`, `Social ${platform}`, "warn", `HTTP ${r.status}, location=${r.location || "none"}`);
      }
    } catch (e) {
      record(`social-${platform}`, `Social ${platform}`, "warn", e.message);
    }
  }

  // 6b. Full internal link/asset crawl (read-only, no auth).
  try {
    const crawl = execFileSync(process.execPath, [path.join(__dirname, "site-crawl.js"), PROD], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180000
    });
    const m = crawl.match(/Checked (\d+) paths: (\d+) ok, (\d+) broken/);
    record("site-crawl", "Internal links and assets", m && Number(m[3]) === 0 ? "pass" : "warn",
      m ? `${m[2]}/${m[1]} paths ok, ${m[3]} broken` : "crawl did not report totals");
  } catch (e) {
    const out = `${e.stdout || ""}\n${e.stderr || ""}`;
    const m = out.match(/Checked (\d+) paths: (\d+) ok, (\d+) broken/);
    const brokenList = (out.match(/^  - .+$/gm) || []).join("; ").slice(0, 300);
    record("site-crawl", "Internal links and assets", "warn",
      m ? `${m[3]} broken of ${m[1]}: ${brokenList}` : "crawl failed");
  }

  // 7. Local staging is optional and only meaningful on this PC.
  try {
    const st = await getJson(`${STAGING}/api/health`);
    record("staging-local", "Local staging backend", st.body?.ok ? "pass" : "warn", st.body?.ok ? `ok; commit ${st.body.commit || "local"}` : `HTTP ${st.status}`);
  } catch {
    record("staging-local", "Local staging backend", "warn", "Not running (optional).");
  }

  // 8. Backups.
  const backup = latestBackup();
  if (backup) {
    const ageHours = (Date.now() - backup.mtime) / 3_600_000;
    record("latest-backup", "Latest local backup", ageHours < 36 ? "pass" : "warn", `${backup.name} (${ageHours.toFixed(1)}h old)`);
  } else {
    record("latest-backup", "Latest local backup", "warn", "No local backup directory found.");
  }
  record("backup-task", "Daily backup task", taskState("Vertex-Daily-File-Backup") === "Ready" ? "pass" : "warn", taskState("Vertex-Daily-File-Backup"));

  const failed = checks.filter((c) => c.status === "fail");
  const warned = checks.filter((c) => c.status === "warn");
  const summary = {
    startedAt,
    finishedAt: new Date().toISOString(),
    production: PROD,
    totals: { pass: checks.filter((c) => c.status === "pass").length, warn: warned.length, fail: failed.length },
    checks
  };

  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const jsonPath = path.join(REPORT_DIR, `school-readiness-${stamp}.json`);
  const mdPath = path.join(REPORT_DIR, "latest.md");
  fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2), "utf8");

  const md = [
    `# School readiness — ${summary.finishedAt}`,
    "",
    `**Result:** ${failed.length ? "FAIL" : warned.length ? "PASS WITH WARNINGS" : "ALL GREEN"}`,
    `**Production:** ${PROD}`,
    `**Checks:** ${summary.totals.pass} pass | ${summary.totals.warn} warn | ${summary.totals.fail} fail`,
    "",
    "| Status | Check | Detail |",
    "|---|---|---|",
    ...checks.map((c) => `| ${c.status.toUpperCase()} | ${c.label.replace(/\|/g, "\\|")} | ${String(c.detail).replace(/\|/g, "\\|")} |`),
    "",
    `JSON: \`${jsonPath}\``,
    ""
  ].join("\n");
  fs.writeFileSync(mdPath, md, "utf8");

  console.log(`\nReport: ${mdPath}`);
  console.log(`${summary.totals.pass} passed, ${summary.totals.warn} warnings, ${summary.totals.fail} failed`);
  process.exit(failed.length ? 1 : 0);
})().catch((err) => {
  console.error("READINESS_SCRIPT_ERROR", err);
  process.exit(2);
});
