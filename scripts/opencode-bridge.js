#!/usr/bin/env node
// Vertex <-> OpenCode live-session bridge.
//
// Run this on the PC where OpenCode is running:
//   node scripts/opencode-bridge.js
//
// It polls the Vertex server for messages the owner sent to "OpenCode" in the
// admin chat, forwards each one to OpenCode, and posts the reply back. The admin
// chat then shows the live session's answer.
//
// Config (env or server/.env):
//   VERTEX_URL              default https://vertex-9s4c.onrender.com
//   OPENCODE_BRIDGE_SECRET  must match the server's (set this on Render too)
//   OPENCODE_CLI            path to opencode-cli.exe (auto-detected)
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

try {
  const envPath = path.join(__dirname, "..", "server", ".env");
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
} catch {}

const VERTEX_URL = (process.env.VERTEX_URL || "https://vertex-9s4c.onrender.com").replace(/\/+$/, "");
const BRIDGE_SECRET = (process.env.OPENCODE_BRIDGE_SECRET || "").trim();

// Auto-detect the CLI.
function findCli() {
  if (process.env.OPENCODE_CLI && fs.existsSync(process.env.OPENCODE_CLI)) return process.env.OPENCODE_CLI;
  const candidates = [
    path.join(process.env.APPDATA || "", "ai.opencode.desktop", "cli"),
  ];
  for (const base of candidates) {
    if (!fs.existsSync(base)) continue;
    // find any version dir
    for (const v of fs.readdirSync(base)) {
      const p = path.join(base, v, "opencode-cli.exe");
      if (fs.existsSync(p)) return p;
    }
  }
  // fallback common path
  const fallback = path.join(process.env.APPDATA || "", "ai.opencode.desktop", "cli", "2.4.5-x64", "opencode-cli.exe");
  return fallback;
}
const CLI = findCli();

if (!BRIDGE_SECRET) {
  console.error("OPENCODE_BRIDGE_SECRET is not set. Add it to server/.env and to Render, then rerun.");
  process.exit(1);
}
if (!fs.existsSync(CLI)) {
  console.error("opencode-cli.exe not found. Set OPENCODE_CLI env var. Looked at:", CLI);
  process.exit(1);
}

async function runOpenCode(prompt) {
  return new Promise((resolve) => {
    const p = spawn(CLI, ["run", "--auto", prompt], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d.toString()));
    p.stderr.on("data", (d) => (err += d.toString()));
    let timer = setTimeout(() => { try { p.kill(); } catch {} resolve("OpenCode timed out."); }, 120000);
    p.on("close", () => {
      clearTimeout(timer);
      const reply = out.trim();
      resolve(reply || ("OpenCode produced no reply. stderr: " + err.trim().slice(0, 200)));
    });
  });
}

async function pollOnce() {
  const r = await fetch(VERTEX_URL + "/api/admin/agents/opencode/pending", {
    headers: { "x-bridge-secret": BRIDGE_SECRET },
    signal: AbortSignal.timeout(20000)
  });
  if (!r.ok) throw new Error("Vertex pending fetch " + r.status);
  const d = await r.json();
  const msgs = (d && d.messages) || [];
  for (const m of msgs) {
    console.log("Forwarding", m.id);
    const reply = await runOpenCode(m.prompt || m.text);
    const rr = await fetch(VERTEX_URL + "/api/admin/agents/opencode/" + m.id + "/reply", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-bridge-secret": BRIDGE_SECRET },
      body: JSON.stringify({ reply }),
      signal: AbortSignal.timeout(20000)
    });
    if (!rr.ok) console.error("Reply post failed", rr.status, await rr.text());
    else console.log("Replied to", m.id);
  }
}

(async () => {
  console.log("Vertex <-> OpenCode bridge");
  console.log("Vertex:", VERTEX_URL);
  console.log("CLI:", CLI);
  while (true) {
    try { await pollOnce(); } catch (err) { console.error("Poll error:", err.message); }
    await new Promise((r) => setTimeout(r, 2500));
  }
})();
