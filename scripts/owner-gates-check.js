#!/usr/bin/env node
// Read-only owner-gate readiness check.
// Never prints secret values, never connects to production SQL, never sends
// email, never touches money or customer data, and never claims an owner-only
// gate is complete without real evidence.
//
// Usage: node scripts/owner-gates-check.js [baseUrl]

const fs = require("fs");
const path = require("path");

const BASE = (process.argv[2] || "https://vertex-9s4c.onrender.com").replace(/\/+$/, "");
const ROOT = path.join(__dirname, "..");
const BACKUP_ROOT = "C:\\Users\\respo\\Vertex-Backups";

const lines = [];
let infraFailures = 0;
function say(status, gate, text) {
  lines.push(`${status.padEnd(10)} ${gate}: ${text}`);
}
function infra(gate, ok, text) {
  say(ok ? "READY" : "FAIL", gate, text);
  if (!ok) infraFailures++;
}
async function get(p) {
  const r = await fetch(BASE + p, { redirect: "manual", signal: AbortSignal.timeout(25000) });
  return { status: r.status, body: await r.text() };
}

(async () => {
  console.log(`Vertex owner-gate readiness — ${BASE}`);

  // Gate 1: production scan pipeline (real phone scan still needs the owner).
  try {
    const h = JSON.parse((await get("/api/health")).body);
    const s = JSON.parse((await get("/api/status")).body);
    const chartOk = (s.checks || []).some((c) => c.name === "Chart scanning" && c.ok);
    infra("1 scan pipeline", h.ok === true && chartOk === true,
      `health ok=${h.ok}, commit=${h.commit}, accounts=${h.accounts}, credits=${h.credits}, Chart scanning=${chartOk}`);
  } catch (e) {
    infra("1 scan pipeline", false, `probe failed: ${e.message}`);
  }
  say("OWNER", "1 real scan", "NOT PROVEN — owner must run one authenticated phone chart scan on /app.");

  // Gate 2: secret rotation (values are never read or printed here).
  say("OWNER", "2 rotate secrets", "NOT PROVEN — owner rotates Groq, FXSynapse, Command door key, personal password in provider consoles.");

  // Gate 3: database backups. Local file backups do NOT cover Supabase.
  const dbDir = path.join(BACKUP_ROOT, "db");
  const dumps = fs.existsSync(dbDir)
    ? fs.readdirSync(dbDir).filter((f) => f.endsWith(".sql")).map((f) => ({ f, size: fs.statSync(path.join(dbDir, f)).size }))
    : [];
  const validDumps = dumps.filter((d) => d.size > 10240);
  if (validDumps.length) {
    say("READY", "3 db backup", `${validDumps.length} verified-size SQL export(s) in ${dbDir}`);
  } else {
    say("WARN", "3 db backup", `No production DB export in ${dbDir}. Run scripts/backup/vertex-prod-db-dump.ps1 after supabase login, or enable Supabase PITR.`);
  }
  const fileDir = path.join(BACKUP_ROOT, "readiness", "latest.md");
  say(fs.existsSync(fileDir) ? "READY" : "WARN", "3 file backup",
    fs.existsSync(fileDir) ? "School sentinel + daily local file backup present" : "No local readiness/backup report yet");

  // Gate 4: email deliverability (needs a real inbox, never faked).
  say("OWNER", "4 email delivery", "NOT PROVEN — owner confirms RESEND_API_KEY/LINK_ALERT_FROM and receipt arrival in a real inbox.");

  // Gate 5: WhatsApp published number consistency + link redirect.
  try {
    const support = fs.readFileSync(path.join(ROOT, "pages", "support.html"), "utf8");
    const kit = fs.readFileSync(path.join(ROOT, "docs", "posting-kit.md"), "utf8");
    const supportOk = support.includes("wa.me/27679146550");
    const kitOk = kit.includes("https://wa.me/27679146550");
    let redirectOk = false;
    try {
      const r = await fetch("https://wa.me/27679146550", { redirect: "manual", signal: AbortSignal.timeout(20000) });
      redirectOk = r.status === 302 || r.status === 301;
    } catch (_) { /* network failure handled by infra below */ }
    infra("5 whatsapp link", supportOk && kitOk && redirectOk,
      `published number consistent=${supportOk && kitOk}, wa.me redirect=${redirectOk}`);
  } catch (e) {
    infra("5 whatsapp link", false, e.message);
  }
  say("OWNER", "5 whatsapp owner", "NOT PROVEN — owner confirms +27 67 914 6550 is his active, staffed WhatsApp.");

  // Gate 6: PayPal-only configuration (no real payment is ever made here).
  try {
    const cfg = (await get("/config.js")).body;
    const links = [...cfg.matchAll(/https:\/\/www\.paypal\.com\/ncp\/payment\/[A-Z0-9]+/g)].map((m) => m[0]);
    infra("6 paypal config", links.length >= 2, `${links.length} branded PayPal checkout links configured`);
  } catch (e) {
    infra("6 paypal config", false, e.message);
  }
  say("OWNER", "6 real paypal", "NOT PROVEN — owner may buy smallest bundle, verify in PayPal, Mark as paid, confirm credits + receipt.");

  // Gate 7: admin lockdown (real data needs owner login).
  try {
    const door = await get("/admin");
    const api = await get("/api/admin/health");
    infra("7 admin lockdown", door.status === 404 && api.status === 401,
      `/admin without door=${door.status}, /api/admin/health without auth=${api.status}`);
  } catch (e) {
    infra("7 admin lockdown", false, e.message);
  }
  say("OWNER", "7 admin data", "NOT PROVEN — owner opens /admin and confirms real rows in every panel.");

  console.log("\n" + lines.join("\n"));
  console.log(`\nAgent-verifiable infrastructure: ${infraFailures === 0 ? "ALL READY" : infraFailures + " FAILED"}`);
  console.log("Owner-only gates are intentionally not marked done without owner evidence.");
  process.exit(infraFailures === 0 ? 0 : 1);
})().catch((e) => {
  console.error("Fatal:", e.message);
  process.exit(1);
});
