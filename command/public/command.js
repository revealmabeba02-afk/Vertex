/* Vertex Command — main controller */
(function () {
  "use strict";

  const API_BASE = "";

  function el(id) { return document.getElementById(id); }

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  async function api(path, opts) {
    opts = opts || {};
    const headers = { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" };
    // Get token from localStorage (set by auth flow)
    const token = localStorage.getItem("vx_command_token");
    if (token) headers["Authorization"] = "Bearer " + token;
    const r = await fetch(API_BASE + path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    if (!r.ok) {
      const err = await r.json().catch(() => ({ error: "Request failed" }));
      throw new Error(err.error || "Request failed (" + r.status + ")");
    }
    return r.json();
  }

  function toast(msg, type) {
    type = type || "info";
    const t = document.createElement("div");
    t.className = "cmd-toast cmd-alert--" + type;
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 4000);
  }

  function fmtNum(n) {
    if (n == null) return "—";
    return Number(n).toLocaleString();
  }

  function fmtMoney(n) {
    if (n == null) return "—";
    return "$" + Number(n).toFixed(2);
  }

  // --- Load Command Overview data ---
  async function loadOverview() {
    try {
      const health = await api("/api/health");
      el("uptime").textContent = health.uptimeSec ? Math.round(health.uptimeSec / 60) + "m" : "—";
    } catch (e) {
      el("uptime").textContent = "—";
    }

    try {
      const stats = await api("/api/admin/stats");
      if (stats) {
        el("m-scans").textContent = fmtNum(stats.scansToday || stats.scans_today || 0);
        el("m-revenue").textContent = fmtMoney(stats.revenueMtd || stats.revenue_mtd || 0);
        el("m-users").textContent = fmtNum(stats.activeUsers || stats.active_users || 0);
      }
    } catch (e) {
      // Stats endpoint may not return these fields — show placeholder
      el("m-scans").textContent = "—";
      el("m-revenue").textContent = "—";
      el("m-users").textContent = "—";
    }

    try {
      const agents = await api("/api/admin/agent-jobs");
      if (agents && agents.jobs) {
        const online = agents.jobs.filter(function (j) { return j.status === "running" || j.status === "done"; }).length;
        el("m-agents").textContent = online + "/" + agents.jobs.length;
      }
    } catch (e) {
      el("m-agents").textContent = "—";
    }

    // Load alerts from error feed + intrusions
    try {
      const errors = await api("/api/admin/errors");
      const intrusions = await api("/api/admin/intrusions");
      const alerts = [];
      if (errors && errors.errors) {
        errors.errors.slice(0, 5).forEach(function (e) {
          alerts.push({ type: "error", text: e.source + ": " + e.message, at: e.at });
        });
      }
      if (intrusions && intrusions.intrusions) {
        intrusions.intrusions.slice(0, 5).forEach(function (i) {
          alerts.push({ type: "warning", text: "Intrusion: " + i.reason + " from " + i.ip, at: i.at });
        });
      }
      const alertsEl = el("alerts");
      if (alerts.length === 0) {
        alertsEl.innerHTML = '<div class="cmd-empty">No recent alerts.</div>';
      } else {
        alertsEl.innerHTML = alerts.map(function (a) {
          return '<div class="cmd-alert cmd-alert--' + a.type + '">' + esc(a.text) + '</div>';
        }).join("");
      }
    } catch (e) {
      el("alerts").innerHTML = '<div class="cmd-empty">Could not load alerts.</div>';
    }

    // Load agent activity
    try {
      const events = await api("/api/admin/agent-events");
      const actEl = el("agent-activity");
      if (events && events.events && events.events.length > 0) {
        actEl.innerHTML = events.events.slice(0, 8).map(function (e) {
          return '<div class="cmd-agent-detail" style="padding:6px 0;border-bottom:1px solid var(--cmd-border)">' +
            '<span class="cmd-mono">' + esc(e.at ? new Date(e.at).toLocaleTimeString() : "") + '</span> ' +
            '<strong>' + esc(e.agent) + '</strong> ' +
            (e.ok ? '<span style="color:var(--cmd-success)">✓</span>' : '<span style="color:var(--cmd-danger)">✗</span>') + ' ' +
            esc(e.text) +
            (e.ms ? ' <span class="cmd-muted">(' + e.ms + 'ms)</span>' : '') +
            '</div>';
        }).join("");
      } else {
        actEl.innerHTML = '<div class="cmd-empty">No agent activity recorded yet.</div>';
      }
    } catch (e) {
      el("agent-activity").innerHTML = '<div class="cmd-empty">Could not load agent activity.</div>';
    }
  }

  // --- Mobile sidebar toggle ---
  function setupMobile() {
    const sidebar = el("sidebar");
    if (!sidebar) return;
    // Create hamburger button for mobile
    const topbar = document.querySelector(".cmd-topbar");
    if (topbar && window.innerWidth <= 768) {
      const btn = document.createElement("button");
      btn.className = "cmd-btn";
      btn.textContent = "☰";
      btn.style.marginRight = "8px";
      btn.addEventListener("click", () => sidebar.classList.toggle("open"));
      topbar.insertBefore(btn, topbar.firstChild);
    }
  }

  // --- Init ---
  document.addEventListener("DOMContentLoaded", function () {
    setupMobile();
    loadOverview();
  });
})();