#!/usr/bin/env node
// Safe post-deploy auth-gate probe.
//
// Sends a deliberately invalid Bearer token to the balance endpoint. A healthy
// fixed server matches the header, asks Supabase to validate it, and returns
// "Your session has expired". The old double-escaped regex rejected the header
// shape first with "Please log in to scan charts."
//
// No real token, account, secret or scan is used.

"use strict";

const base = (process.argv[2] || process.env.VERTEX_BASE_URL || "https://vertex-9s4c.onrender.com").replace(/\/+$/, "");

async function getJson(path, options = {}) {
  const res = await fetch(base + path, {
    ...options,
    signal: AbortSignal.timeout(30000)
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 300) }; }
  return { status: res.status, body };
}

(async () => {
  const failures = [];

  const health = await getJson("/api/health");
  console.log("health", health.status, JSON.stringify({ ok: health.body.ok, commit: health.body.commit }));
  if (health.status !== 200 || health.body.ok !== true) failures.push("health not ok");

  const probe = await getJson("/api/credits/balance", {
    headers: { Authorization: "Bearer dummy.invalid.auth.gate.token" }
  });
  console.log("auth probe", probe.status, JSON.stringify(probe.body));

  const message = String(probe.body?.error || "");
  if (probe.status !== 401) failures.push(`expected 401, got ${probe.status}`);
  if (/Please log in to scan charts/i.test(message)) {
    failures.push("Bearer header did not match: old double-escaped regex is still deployed");
  }
  if (!/session has expired/i.test(message)) {
    failures.push("unexpected auth probe message: " + message);
  }

  if (failures.length) {
    console.error("\nFAIL");
    for (const f of failures) console.error(" - " + f);
    process.exit(1);
  }
  console.log("\nPASS: Bearer auth gate reaches token validation.");
})().catch((err) => {
  console.error("VERIFY_ERROR", err.message);
  process.exit(1);
});
