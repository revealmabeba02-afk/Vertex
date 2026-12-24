#!/usr/bin/env node
// Read-only Supabase connectivity / schema probe.
//
// Purpose: given only a Supabase Project URL + anon/publishable key, report
// what the project exposes vs what this Vertex build requires. It never
// creates, alters, deletes, inserts or updates anything, never executes an RPC
// with side effects, and never prints keys or customer data.
//
// Usage:
//   node scripts/supabase-probe.js
// Reads SUPABASE_URL and SUPABASE_ANON_KEY from environment or server/.env.
//
// Because PostgREST only exposes objects granted to the `anon` role, "not
// visible to anon" is NOT proof that a function is missing. Run
// supabase/READONLY_CATALOG_CHECK.sql in the SQL editor for a definitive list.

const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");

function loadEnv() {
  const out = { ...process.env };
  const envPath = path.join(root, "server", ".env");
  if (!fs.existsSync(envPath)) return out;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i < 1) continue;
    const k = t.slice(0, i).trim();
    const v = t.slice(i + 1).trim().replace(/^["']|["']$/g, "");
    if (!(k in out)) out[k] = v;
  }
  return out;
}

function requiredFromCode() {
  let code = "";
  for (const name of fs.readdirSync(path.join(root, "server"))) {
    if (name.endsWith(".js")) code += fs.readFileSync(path.join(root, "server", name), "utf8") + "\n";
  }
  const rpcs = new Set();
  for (const m of code.matchAll(/(?:supabaseRpc|rpc)\(\s*["']([^"']+)["']/g)) rpcs.add(m[1]);
  const tables = new Set();
  for (const m of code.matchAll(/\/rest\/v1\/([a-zA-Z_][\w]*)/g)) if (m[1] !== "rpc") tables.add(m[1]);
  return { rpcs: [...rpcs].sort(), tables: [...tables].sort() };
}

function definedInSql() {
  const defined = new Set();
  const dir = path.join(root, "supabase");
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".sql")) continue;
    const sql = fs.readFileSync(path.join(dir, name), "utf8");
    for (const m of sql.matchAll(/create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?([a-zA-Z_][\w]*)\s*\(/gi)) {
      defined.add(m[1]);
    }
  }
  return defined;
}

function validateUrl(url) {
  let u;
  try { u = new URL(url); } catch { return "URL is not parseable"; }
  if (u.protocol !== "https:") return "URL must use https://";
  if (!u.hostname.endsWith(".supabase.co")) return "Hostname is not a Supabase project host (*.supabase.co)";
  if (/dummy|your-project|example|placeholder/i.test(u.hostname)) return "URL looks like a placeholder, not a real project";
  return null;
}

async function main() {
  const env = loadEnv();
  const url = (env.SUPABASE_URL || "").replace(/\/+$/, "");
  const anon = env.SUPABASE_ANON_KEY || "";
  if (!url || !anon) {
    console.log("SUPABASE_URL and SUPABASE_ANON_KEY are required (env or server/.env).");
    console.log("Nothing was contacted.");
    process.exit(2);
  }
  const urlErr = validateUrl(url);
  if (urlErr) {
    console.log("Refusing to probe: " + urlErr);
    console.log("Nothing was contacted.");
    process.exit(2);
  }
  if (anon.length < 40 || /dummy|your|example|placeholder/i.test(anon)) {
    console.log("Refusing to probe: SUPABASE_ANON_KEY looks like a placeholder.");
    console.log("Nothing was contacted.");
    process.exit(2);
  }

  const headers = { apikey: anon, Authorization: `Bearer ${anon}` };
  const req = async (p, accept = "application/json") => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const r = await fetch(url + p, { method: "GET", headers: { ...headers, Accept: accept }, signal: controller.signal });
      let body = null;
      try { body = await r.json(); } catch {}
      return { status: r.status, body };
    } finally { clearTimeout(timer); }
  };

  const reqs = [
    ["rest/v1/", "application/openapi+json"],
    ["auth/v1/settings", "application/json"]
  ];
  const [openapi, auth] = await Promise.all(reqs.map(([p, a]) => req("/" + p, a)));

  const report = [];
  report.push("=== Supabase read-only probe ===");
  report.push("Project host: " + new URL(url).hostname + " (keys redacted)");
  report.push("PostgREST root (/rest/v1/): HTTP " + openapi.status);
  report.push("Auth settings (/auth/v1/settings): HTTP " + auth.status);

  const required = requiredFromCode();
  const defined = definedInSql();
  report.push("");
  report.push("Required by server code: " + required.rpcs.length + " RPCs, " + required.tables.length + " REST table paths");
  report.push("Defined in this repo's SQL: " + defined.size + " functions");
  const neverDefined = required.rpcs.filter((r) => !defined.has(r));
  report.push("RPCs called by server but NOT defined in any SQL file here: " + (neverDefined.join(", ") || "none"));

  if (openapi.status === 200 && openapi.body && openapi.body.paths) {
    const paths = Object.keys(openapi.body.paths);
    const visibleRpcs = new Set(paths.filter((p) => p.startsWith("/rpc/")).map((p) => p.slice(5)));
    const visibleTables = new Set(paths.filter((p) => !p.startsWith("/rpc/") && p.startsWith("/")).map((p) => p.slice(1)));
    report.push("");
    report.push("Visible to `anon` via PostgREST: " + visibleRpcs.size + " RPCs, " + visibleTables.size + " tables/views");
    const missingRpcs = required.rpcs.filter((r) => !visibleRpcs.has(r));
    const missingTables = required.tables.filter((t) => !visibleTables.has(t));
    report.push("RPCs not visible to anon (may be authenticated-only, verify with catalog SQL): " + missingRpcs.join(", "));
    report.push("Tables not visible to anon: " + missingTables.join(", "));
  } else {
    report.push("OpenAPI schema unavailable — run READONLY_CATALOG_CHECK.sql in the SQL editor.");
  }

  if (auth.status === 200 && auth.body) {
    const b = auth.body;
    report.push("");
    report.push("Auth settings (non-secret):");
    report.push("  email enabled: " + Boolean(b.external && b.external.email && b.external.email.enabled));
    report.push("  email autoconfirm: " + String(b.mailer_autoconfirm));
    report.push("  site_url: " + String(b.site_url || "(none)"));
    report.push("  redirect urls: " + JSON.stringify(b.uri_allow_list || []));
  }

  report.push("");
  report.push("No data was modified. For a definitive schema list, run");
  report.push("supabase/READONLY_CATALOG_CHECK.sql in the target project's SQL editor.");
  console.log(report.join("\n"));
}

main().catch((err) => {
  console.error("Probe failed:", err && err.message ? err.message : err);
  process.exit(1);
});
