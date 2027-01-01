#!/usr/bin/env node
// Read-only internal link + asset audit for a Vertex deployment.
// Usage: node scripts/site-crawl-check.js [baseUrl]
// No auth, no SQL, no money actions, no secret values printed.
// Exits 1 if any linked page/asset returns an error or falls through to "/".

"use strict";

const BASE = (process.argv[2] || process.env.VERTEX_AUDIT_URL || "https://vertex-9s4c.onrender.com").replace(/\/+$/, "");
const ENTRY_PAGES = ["/", "/login", "/signup", "/app", "/support", "/terms", "/privacy", "/pay", "/status", "/forgot-password", "/mentorship"];
const SKIP_PREFIXES = ["/api", "/admin", "/go/", "/command", "/kings-door", "/open-admin", "/logout"];

function cleanPath(raw) {
  let p = String(raw || "").trim();
  if (!p.startsWith("/") || p.startsWith("//")) return null;
  p = p.split("#")[0].split("?")[0];
  if (!p || p.startsWith("/api") || p.startsWith("/admin")) return null;
  if (SKIP_PREFIXES.some((s) => p.startsWith(s))) return null;
  if (/\.(png|jpe?g|webp|svg|ico|gif|css|js|json|webmanifest|xml|woff2?|ttf)$/i.test(p)) return p;
  return p;
}

async function fetchOne(url) {
  try {
    const r = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(25000) });
    const text = await r.text().catch(() => "");
    return { status: r.status, location: r.headers.get("location") || "", text };
  } catch (e) {
    return { status: 0, location: "", text: "", error: e.message };
  }
}

(async () => {
  console.log(`Auditing ${BASE}`);
  const visited = new Set();
  const broken = [];
  const ok = [];

  async function check(path) {
    if (visited.has(path)) return;
    visited.add(path);
    const r = await fetchOne(`${BASE}${path}`);
    const redirToRoot = r.status >= 300 && r.status < 400 && (r.location === "/" || r.location === `${BASE}/`);
    if (r.status >= 400 || r.status === 0 || redirToRoot) {
      broken.push({ path, status: r.status, location: r.location, error: r.error, reason: redirToRoot ? "302 catch-all (route not deployed)" : r.error || `HTTP ${r.status}` });
      console.log(`FAIL  ${path} — ${redirToRoot ? "302 catch-all (route not deployed)" : r.error || `HTTP ${r.status}`}`);
    } else {
      ok.push({ path, status: r.status });
      console.log(`ok    ${path} — HTTP ${r.status}${r.location ? ` → ${r.location}` : ""}`);
    }
    return r;
  }

  // Fetch entry pages and collect same-origin href/src references.
  const discovered = new Set();
  for (const p of ENTRY_PAGES) {
    const r = await check(p);
    if (!r || !/<html|<!doctype/i.test(r.text)) continue;
    for (const m of r.text.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi)) {
      const clean = cleanPath(m[1]);
      if (clean) discovered.add(clean);
    }
  }
  for (const p of [...discovered].sort()) await check(p);

  // Config sanity.
  const cfg = await fetchOne(`${BASE}/config.js`);
  if (cfg.status === 200) {
    try {
      const json = JSON.parse(cfg.text.replace(/^window\.APP_CONFIG\s*=\s*/, "").replace(/;\s*$/, ""));
      const blank = Object.entries(json.paypalCheckout || {}).filter(([, u]) => !u);
      if (blank.length) {
        broken.push({ path: "/config.js", status: 200, reason: `blank PayPal checkout entries: ${blank.map(([k]) => k).join(", ")}` });
        console.log(`FAIL  /config.js — blank PayPal checkout entries: ${blank.map(([k]) => k).join(", ")}`);
      } else {
        console.log(`ok    /config.js — ${Object.keys(json.paypalCheckout || {}).length} non-empty PayPal checkout links`);
      }
    } catch (e) {
      broken.push({ path: "/config.js", status: 200, reason: `invalid JSON: ${e.message}` });
      console.log(`FAIL  /config.js — invalid JSON: ${e.message}`);
    }
  }

  console.log(`\nChecked ${visited.size} paths: ${ok.length} ok, ${broken.length} broken`);
  if (broken.length) {
    console.log("Broken:");
    for (const b of broken) console.log(`  - ${b.path}: ${b.reason}`);
  }
  process.exit(broken.length ? 1 : 0);
})().catch((e) => {
  console.error("CRAWL_ERROR", e);
  process.exit(2);
});
