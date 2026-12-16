#!/usr/bin/env node
// Vertex <-> OpenCode live-session bridge.
//
// Run this on the PC where OpenCode is running:
//   node scripts/opencode-bridge.js
//
// It polls the Vertex server for messages the owner sent to "OpenCode" in the
// admin chat, forwards each one to a dedicated OpenCode session, waits for the
// reply, and posts it back. The admin chat then shows the live session's answer.
//
// Config (env or .env in server/):
//   VERTEX_URL            default https://vertex-9s4c.onrender.com
//   OPENCODE_BRIDGE_SECRET  must match the server's (set on Render)
//   OPENCODE_SERVER_URL   default http://127.0.0.1:28894
//   OPENCODE_BRIDGE_DIR    working dir for the OpenCode session
//   OPENCODE_SESSION_TITLE default "Vertex admin - OpenCode live chat"
const fs = require("fs");
const path = require("path");

// Load server/.env if present (best effort, no dependency).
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
const OC_URL = (process.env.OPENCODE_SERVER_URL || "http://127.0.0.1:28894").replace(/\/+$/, "");
const OC_DIR = process.env.OPENCODE_BRIDGE_DIR || process.cwd();
const SESSION_TITLE = process.env.OPENCODE_SESSION_TITLE || "Vertex admin - OpenCode live chat";
const STATE_FILE = path.join(process.env.HOME || process.env.USERPROFILE || ".", ".vertex-opencode-bridge.json");

if (!BRIDGE_SECRET) {
  console.error("OPENCODE_BRIDGE_SECRET is not set. Set it in server/.env and on Render, then rerun.");
  process.exit(1);
}

let sessionID = null;
try {
  const st = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  if (st && st.sessionID) sessionID = st.sessionID;
} catch {}

async function ocFetch(pathname, opts) {
  const r = await fetch(OC_URL + pathname, opts);
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  if (!r.ok) throw new Error("OpenCode " + r.status + " " + pathname + ": " + (json && (json.message || json.error) || text.slice(0, 200));
  return json;
}

async function ensureSession() {
  if (sessionID) {
    try { await ocFetch("/api/session/" + sessionID); return sessionID; } catch { sessionID = null; }
  }
  const created = await ocFetch("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: SESSION_TITLE, location: { directory: OC_DIR } })
  });
  sessionID = created && created.data && created.data.id;
  if (!sessionID) throw new Error("Could not create OpenCode session.");
  fs.writeFileSync(STATE_FILE, JSON.stringify({ sessionID }, null, 2));
  console.log("Created OpenCode session:", sessionID);
  return sessionID;
}

async function promptAndWait(text) {
  const sid = await ensureSession();
  await ocFetch("/api/session/" + sid + "/prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text })
  });
  // wait for completion
  await ocFetch("/api/experimental/session/" + sid + "/wait", { method: "POST" });
  const msgs = await ocFetch("/api/session/" + sid + "/message?limit=5&order=desc");
  const data = (msgs && msgs.data) || [];
  // find latest assistant message with text content
  for (const m of data) {
    if (m.type === "assistant" && Array.isArray(m.content)) {
      const textPart = m.content.find((c) => c.type === "text" && c.text);
      if (textPart) return textPart.text;
    }
  }
  return "(no reply text)";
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
    try {
      console.log("Forwarding message", m.id);
      const reply = await promptAndWait(m.text);
      const rr = await fetch(VERTEX_URL + "/api/admin/agents/opencode/" + m.id + "/reply", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-bridge-secret": BRIDGE_SECRET },
        body: JSON.stringify({ reply }),
        signal: AbortSignal.timeout(20000)
      });
      if (!rr.ok) console.error("Reply post failed", rr.status);
      else console.log("Replied to", m.id);
    } catch (err) {
      console.error("Failed to handle", m.id, err.message);
      try {
        await fetch(VERTEX_URL + "/api/admin/agents/opencode/" + m.id + "/reply", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-bridge-secret": BRIDGE_SECRET },
          body: JSON.stringify({ error: err.message }),
          signal: AbortSignal.timeout(20000)
        });
      } catch {}
    }
  }
}

(async () => {
  console.log("Vertex <-> OpenCode bridge");
  console.log("Vertex:", VERTEX_URL);
  console.log("OpenCode:", OC_URL);
  while (true) {
    try { await pollOnce(); } catch (err) { console.error("Poll error:", err.message); }
    await new Promise((r) => setTimeout(r, 2500));
  }
})();
