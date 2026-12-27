/* Vertex Command - main controller */
(function () {
  "use strict";

  const auth = window.VertexCommandAuth;

  // Auth guard: redirect to login if there is no access or refresh token.
  if (!auth || !auth.hasSession()) {
    window.location.replace("/command/login");
    return;
  }

  // Logout handler
  document.addEventListener("DOMContentLoaded", function () {
    const btn = document.getElementById("cmd-logout");
    if (btn) {
      btn.addEventListener("click", function (e) {
        e.preventDefault();
        auth.clearSession();
        window.location.replace("/command/login");
      });
    }
  });

  const API_BASE = "";

  function el(id) { return document.getElementById(id); }

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // Shared session-aware API helper: refreshes the token when needed and
  // redirects to the login page when the session cannot be renewed.
  async function api(path, opts) {
    return auth.api(API_BASE + path, opts);
  }

  function fmtNum(n) {
    if (n == null) return "-";
    return Number(n).toLocaleString();
  }

  function fmtMoney(n) {
    if (n == null) return "-";
    return "$" + Number(n).toFixed(2);
  }

  function ageLabel(mins) {
    if (mins == null) return "";
    if (mins < 1) return "just now";
    if (mins < 60) return mins + "m ago";
    if (mins < 1440) return Math.floor(mins / 60) + "h ago";
    return Math.floor(mins / 1440) + "d ago";
  }

  function utcDayLabel(day) {
    try {
      return new Date(String(day) + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
    } catch (_) {
      return String(day || "");
    }
  }

  function renderBars(container, rows, maxValue, labelFn, valueFn, unit) {
    if (!container) return false;
    if (!Array.isArray(rows) || rows.length === 0) {
      container.innerHTML = '<div class="cmd-empty">No data yet.</div>';
      return false;
    }
    const max = Math.max(1, Number(maxValue) || 0);
    container.innerHTML = rows.map(function (row) {
      const value = Math.max(0, Number(valueFn(row)) || 0);
      const pct = Math.round((value / max) * 100);
      return '<div class="cmd-bar-row">' +
        '<div class="cmd-bar-label">' + esc(labelFn(row)) + '</div>' +
        '<div class="cmd-bar-track"><div class="cmd-bar-fill" style="width:' + pct + '%"></div></div>' +
        '<div class="cmd-bar-value">' + value + ' ' + esc(unit) + '</div>' +
        '</div>';
    }).join("");
    return true;
  }

  // --- Load Command Overview data ---
  async function loadOverview() {
    try {
      const health = await api("/api/health");
      if (el("uptime")) el("uptime").textContent = health.uptimeSec ? Math.round(health.uptimeSec / 60) + "m" : "-";
    } catch (e) {
      if (el("uptime")) el("uptime").textContent = "-";
    }

    // Real stats: totals + usage + daily sign-ins + pending/open checkouts.
    try {
      const s = await api("/api/admin/stats");
      if (el("m-scans")) el("m-scans").textContent = fmtNum(s.scansToday);
      if (el("m-logins")) el("m-logins").textContent = fmtNum(s.loggedInToday);
      if (el("m-current-checkouts")) el("m-current-checkouts").textContent = fmtNum(s.pendingCount);
      if (el("m-scanners")) el("m-scanners").textContent = fmtNum(s.activeScannersToday);
      if (el("m-users")) el("m-users").textContent = fmtNum(s.totalUsers);
      if (el("m-revenue")) el("m-revenue").textContent = fmtMoney(s.totalRevenue);

      if (el("usage-summary")) {
        el("usage-summary").innerHTML =
          '<span><strong>' + fmtNum(s.scansToday) + '</strong> scans today</span>' +
          '<span><strong>' + fmtNum(s.scans7d) + '</strong> scans 7d</span>' +
          '<span><strong>' + fmtNum(s.scans14d) + '</strong> scans 14d</span>' +
          '<span><strong>' + fmtNum(s.activeScannersToday) + '</strong> scanned today</span>' +
          '<span><strong>' + fmtNum(s.activeScanners7d) + '</strong> scanned 7d</span>';
      }
      if (!Array.isArray(s.scansByDay)) {
        if (el("usage-bars")) el("usage-bars").innerHTML = '<div class="cmd-empty">Usage analytics unavailable. Check admin_scan_analytics.</div>';
      } else {
        const maxScans = Math.max.apply(null, s.scansByDay.map(function (r) { return Number(r.scans) || 0; }).concat([1]));
        renderBars(el("usage-bars"), s.scansByDay.slice().reverse(), maxScans, function (r) { return utcDayLabel(r.day); }, function (r) { return r.scans; }, "scans");
      }

      if (el("login-summary")) {
        el("login-summary").innerHTML =
          '<span><strong>' + fmtNum(s.loggedInToday) + '</strong> logged in today</span>' +
          '<span><strong>' + fmtNum(s.loggedIn7d) + '</strong> logged in 7d</span>' +
          '<span><strong>' + fmtNum(s.totalUsers) + '</strong> total users</span>';
      }
      const loginList = el("login-list");
      if (loginList) {
        if (s.loggedInToday === null || !Array.isArray(s.loggedInTodayUsers)) {
          loginList.innerHTML = '<div class="cmd-empty">Sign-in history unavailable.</div>';
        } else if (s.loggedInTodayUsers.length === 0) {
          loginList.innerHTML = '<div class="cmd-empty">No sign-ins recorded today yet.</div>';
        } else {
          loginList.innerHTML = s.loggedInTodayUsers.map(function (u) {
            let when = "";
            try { when = new Date(u.lastSignInAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); } catch (_) {}
            return '<div class="cmd-list-row"><div><div class="cmd-list-main">' + esc(u.email) + '</div>' +
              '<div class="cmd-list-sub">Last sign-in today</div></div>' +
              '<div class="cmd-mono cmd-muted">' + esc(when) + '</div></div>';
          }).join("");
        }
      }

      if (el("pending-summary")) {
        el("pending-summary").innerHTML =
          '<span><strong>' + fmtNum(s.pendingCount) + '</strong> pending orders</span>' +
          '<span><strong>' + fmtMoney(s.pendingAmountUsd) + '</strong> pending value</span>' +
          '<span class="cmd-muted">Not revenue until verified and marked paid</span>';
      }
      const pendingList = el("pending-list");
      if (pendingList) {
        if (!Array.isArray(s.pendingOrders)) {
          pendingList.innerHTML = '<div class="cmd-empty">Pending orders unavailable. Check the payments migration.</div>';
        } else if (s.pendingOrders.length === 0) {
          pendingList.innerHTML = '<div class="cmd-empty">No open checkouts or pending orders in the last 48 hours.</div>';
        } else {
          pendingList.innerHTML = s.pendingOrders.slice(0, 12).map(function (o) {
            return '<div class="cmd-list-row"><div><div class="cmd-list-main">' + esc(o.email || "unknown account") + '</div>' +
              '<div class="cmd-list-sub">' + esc(o.bundle || "bundle") + ' - ' + Number(o.scans || 0) + ' scans - opened ' + esc(ageLabel(o.ageMinutes)) + '</div></div>' +
              '<div class="cmd-mono">' + fmtMoney(o.amountUsd) + '</div></div>';
          }).join("") +
            (s.pendingOrders.length > 12 ? '<div class="cmd-note">+ ' + (s.pendingOrders.length - 12) + ' more in Finance / Approvals.</div>' : "");
        }
      }
    } catch (e) {
      const msg = "Unavailable: " + e.message;
      // Metric cards: show error state instead of leaving the initial dash
      ["m-scans", "m-logins", "m-current-checkouts", "m-scanners", "m-users", "m-revenue"].forEach(function (id) {
        if (el(id)) el(id).textContent = "err";
      });
      const ids = ["usage-summary", "login-summary", "pending-summary"];
      ids.forEach(function (id) { if (el(id)) el(id).textContent = msg; });
      ["usage-bars", "login-list", "pending-list"].forEach(function (id) {
        if (el(id)) el(id).innerHTML = '<div class="cmd-empty">' + esc(e.message) + '</div>';
      });
      console.error("Overview stats failed:", e.message);
    }

    // Agents Active (24h): registered roster from agent-roles, measured activity
    // (status running/done = an event within the last 24h) from agent-jobs.
    try {
      const results = await Promise.all([
        api("/api/admin/agent-roles"),
        api("/api/admin/agent-jobs")
      ]);
      const roles = results[0];
      const jobs = results[1];
      if (el("m-agents")) {
        const total = roles && typeof roles.count === "number"
          ? roles.count
          : (roles && Array.isArray(roles.agents) ? roles.agents.length : null);
        const active = jobs && Array.isArray(jobs.jobs)
          ? jobs.jobs.filter(function (j) { return j.status === "running" || j.status === "done"; }).length
          : null;
        el("m-agents").textContent = (total !== null && active !== null) ? active + "/" + total : "-";
      }
    } catch (e) {
      if (el("m-agents")) el("m-agents").textContent = "-";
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
      if (el("alerts")) el("alerts").innerHTML = '<div class="cmd-empty">Could not load alerts.</div>';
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
            (e.ok ? '<span style="color:var(--cmd-success)">ok</span>' : '<span style="color:var(--cmd-danger)">err</span>') + ' ' +
            esc(e.text) +
            (e.ms ? ' <span class="cmd-muted">(' + e.ms + 'ms)</span>' : '') +
            '</div>';
        }).join("");
      } else {
        actEl.innerHTML = '<div class="cmd-empty">No agent activity recorded yet.</div>';
      }
    } catch (e) {
      if (el("agent-activity")) el("agent-activity").innerHTML = '<div class="cmd-empty">Could not load agent activity.</div>';
    }
  }

  // --- Mobile sidebar toggle ---
  function setupMobile() {
    const sidebar = el("sidebar");
    if (!sidebar) return;
    const topbar = document.querySelector(".cmd-topbar");
    if (topbar && window.innerWidth <= 768) {
      const btn = document.createElement("button");
      btn.className = "cmd-btn";
      btn.textContent = "Menu";
      btn.style.marginRight = "8px";
      btn.addEventListener("click", function () { sidebar.classList.toggle("open"); });
      topbar.insertBefore(btn, topbar.firstChild);
    }
  }

  // --- Init ---
  document.addEventListener("DOMContentLoaded", function () {
    setupMobile();
    loadOverview();
  });
})();
