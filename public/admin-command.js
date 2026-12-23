/* ==========================================================================
   Vertex Command Center — admin controller
   Reads only existing, already-gated endpoints. No writes, no actions.
   Loaded only by pages/admin.html.
   ========================================================================== */
(function () {
  "use strict";

  var AGENT_LABEL = {
    "001": "001 Operator",
    "002": "002 Intel",
    "003": "003 Warden",
    "004": "004 Watchman",
    q2: "Q2 Assistant",
    q3: "Q3 Scan explainer",
    p1: "P1 Mail",
    opencode: "OpenCode",
    support: "Support",
    follower: "Follower",
    system: "System"
  };

  function el(id) { return document.getElementById(id); }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function fmtTime(iso) {
    if (!iso) return "—";
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return "—";
      return d.toLocaleString(undefined, {
        month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
      });
    } catch (e) { return "—"; }
  }

  function relTime(iso) {
    if (!iso) return "—";
    var ts = Date.parse(iso);
    if (!isFinite(ts)) return "—";
    var sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (sec < 60) return sec + "s ago";
    var min = Math.floor(sec / 60);
    if (min < 60) return min + "m ago";
    var hr = Math.floor(min / 60);
    if (hr < 24) return hr + "h " + (min % 60) + "m ago";
    return Math.floor(hr / 24) + "d ago";
  }

  function fmtUptime(sec) {
    if (typeof sec !== "number" || !isFinite(sec) || sec < 0) return "—";
    var s = Math.floor(sec);
    var d = Math.floor(s / 86400);
    var h = Math.floor((s % 86400) / 3600);
    var m = Math.floor((s % 3600) / 60);
    if (d) return d + "d " + h + "h";
    if (h) return h + "h " + m + "m";
    if (m) return m + "m " + (s % 60) + "s";
    return s + "s";
  }

  function fmtMs(ms) {
    return typeof ms === "number" && isFinite(ms) ? ms + " ms" : "—";
  }

  // Owner-only view: show the full address so real accounts are recognisable.
  function displayEmail(email) {
    return String(email || "").trim() || "—";
  }

  function setText(id, text, cls) {
    var node = el(id);
    if (!node) return;
    node.textContent = text;
    if (cls !== undefined) node.className = cls;
  }

  function pill(text, kind) {
    return '<span class="cc-pill cc-pill--' + kind + '">' + esc(text) + "</span>";
  }

  function row(title, meta, side) {
    return '<div class="cc-row"><div class="cc-row__main">' +
      '<div class="cc-row__title">' + title + "</div>" +
      (meta ? '<div class="cc-row__meta">' + meta + "</div>" : "") +
      "</div>" + (side ? '<div class="cc-row__side">' + side + "</div>" : "") + "</div>";
  }

  function empty(text) { return '<div class="cc-empty">' + esc(text) + "</div>"; }

  function api(path, auth) {
    return fetch(path, { headers: auth, signal: AbortSignal.timeout(15000) })
      .then(function (res) {
        return res.json().catch(function () { return null; }).then(function (data) {
          return { ok: res.ok, status: res.status, data: data };
        });
      })
      .catch(function (err) {
        return { ok: false, status: 0, data: null, error: err && err.message };
      });
  }

  function latestEvent(events, id) {
    if (!Array.isArray(events)) return null;
    for (var i = 0; i < events.length; i += 1) {
      if (String(events[i].agent) === id) return events[i];
    }
    return null;
  }

  function statusPill(id, text, kind) {
    setText(id, text, "cc-pill cc-pill--" + kind);
  }

  function lastActivity(id, events, agentId, fallback) {
    var ev = latestEvent(events, agentId);
    var node = el(id);
    if (!node) return;
    node.textContent = ev ? (ev.text + " · " + fmtTime(ev.at)) : fallback;
  }

  function render(brainRes, healthRes, ordersRes, supportRes, statsRes, truthRes, auditRes, eventsRes, agentsRes, rawHealthRes) {
    var brain = brainRes.ok ? brainRes.data : null;
    var health = healthRes.ok ? healthRes.data : null;
    var orders = ordersRes.ok && ordersRes.data && Array.isArray(ordersRes.data.orders) ? ordersRes.data.orders : null;
    var messages = supportRes.ok && supportRes.data && Array.isArray(supportRes.data.messages) ? supportRes.data.messages : null;
    var stats = statsRes.ok ? statsRes.data : null;
    var truth = truthRes.ok ? truthRes.data : null;
    var audit = auditRes.ok && auditRes.data && Array.isArray(auditRes.data.items) ? auditRes.data.items : null;
    var agentsData = agentsRes && agentsRes.ok ? agentsRes.data : null;

    var checks = health && Array.isArray(health.checks) ? health.checks : [];
    var failing = checks.filter(function (c) { return !c.ok; });
    // Primary source for hunter last-activity and the event count is the
    // dedicated events endpoint; /api/brain is the fallback.
    var events = eventsRes && eventsRes.ok && eventsRes.data && Array.isArray(eventsRes.data.events)
      ? eventsRes.data.events
      : (brain && Array.isArray(brain.events) ? brain.events : []);
    var watcher = brain && brain.watcher ? brain.watcher : null;
    var providers = brain && brain.providers ? brain.providers : (truth && truth.ai) || {};
    var pendingOrders = orders || [];
    var openSupport = (messages || []).filter(function (m) { return m && m.status !== "resolved"; });

    /* ---------------- Overview ---------------- */
    var healthPercent = health && typeof health.percent === "number" ? health.percent + "%" : "—";
    setText("cc-health", healthPercent, "cc-stat__value" + (healthPercent !== "—" ? " is-accent" : ""));
    setText("cc-health-hint", checks.length ? (checks.length - failing.length) + " of " + checks.length + " checks OK" : "Health endpoint unavailable");

    var q2Ready = !!(providers && (providers.gemini || providers.groq || providers.anthropic || providers.opencodeGo));
    var watcherActive = !!(watcher && Array.isArray(watcher.watching) && watcher.watching.length);
    var operatorReady = !!brain;
    var activeCount = (operatorReady ? 1 : 0) + (q2Ready ? 1 : 0) + (watcherActive ? 1 : 0);
    setText("cc-hunters", activeCount + " / 6", "cc-stat__value");
    setText(
      "cc-hunters-hint",
      (operatorReady ? "001 available" : "001 unknown") +
      " · 002 scheduled · 003 standby · " +
      (watcherActive ? "004 watching" : "004 idle") +
      " · Q3 disabled"
    );

    var approvalCount = pendingOrders.length + openSupport.length;
    setText("cc-approvals", String(approvalCount), "cc-stat__value" + (approvalCount ? " is-warn" : ""));
    setText(
      "cc-approvals-hint",
      pendingOrders.length + " payment" + (pendingOrders.length === 1 ? "" : "s") +
      " · " + openSupport.length + " support"
    );
    setText("cc-appr-orders", String(pendingOrders.length), "cc-stat__value" + (pendingOrders.length ? " is-warn" : ""));
    setText("cc-appr-support", String(openSupport.length), "cc-stat__value" + (openSupport.length ? " is-warn" : ""));

    var alerts = [];
    if (watcher && watcher.lastError) alerts.push("Watcher — " + watcher.lastError);
    failing.forEach(function (c) { alerts.push((c.name || "Check") + " — " + (c.detail || "failing")); });
    setText("cc-alerts", String(alerts.length), "cc-stat__value" + (alerts.length ? " is-warn" : ""));
    setText("cc-alerts-hint", alerts.length ? alerts.slice(0, 2).join(" · ") : "No active alerts");

    var needList = [];
    pendingOrders.slice(0, 3).forEach(function (o) {
      needList.push(row(
        "Payment #" + esc(String(o.id).slice(0, 8)) + " — " + esc(o.bundle || "bundle"),
        esc(displayEmail(o.email)) + " · $" + Number(o.amount_usd || 0).toFixed(2) + " · " + fmtTime(o.created_at),
        pill("payment", "warn")
      ));
    });
    openSupport.slice(0, 3).forEach(function (m) {
      needList.push(row(
        "Support #" + esc(String(m.id).slice(0, 8)) + " — " + esc(String(m.message || "").slice(0, 60)),
        esc(displayEmail(m.email)) + " · " + fmtTime(m.created_at),
        pill("support", "warn")
      ));
    });
    el("cc-approval-list").innerHTML = needList.length ? needList.join("") : empty("Nothing waiting for approval.");

    el("cc-alert-list").innerHTML = alerts.length
      ? alerts.slice(0, 5).map(function (a) { return row(esc(a), "", pill("alert", "warn")); }).join("")
      : empty("No active alerts.");

    /* ---------------- System deep view ---------------- */
    // /api/health for process facts, /api/admin/agents for bridge, providers
    // and the agent-status strip. Only real values; missing data reads as "—".
    var rawHealth = rawHealthRes && rawHealthRes.ok ? rawHealthRes.data : null;
    var ag = agentsData || {};
    setText("deep-uptime", rawHealth ? fmtUptime(rawHealth.uptimeSec) : "—");
    setText("deep-uptime-hint", rawHealth && typeof rawHealth.uptimeSec === "number"
      ? rawHealth.uptimeSec + "s · /api/health" : "Health endpoint unavailable");
    setText("deep-node", rawHealth && rawHealth.nodeVersion ? rawHealth.nodeVersion : "—");
    setText("deep-memory", rawHealth && typeof rawHealth.memoryRssMb === "number"
      ? rawHealth.memoryRssMb + " MB" : "—");
    setText("deep-memory-hint", rawHealth && typeof rawHealth.memoryHeapMb === "number"
      ? "heap used " + rawHealth.memoryHeapMb + " MB · process.memoryUsage()" : "process.memoryUsage() unavailable");
    var eventCount = typeof ag.eventCount === "number" ? ag.eventCount : events.length;
    setText("deep-events", agentsData ? String(eventCount) : "—");
    setText("deep-bridge", agentsData ? (ag.bridgeOnline ? "Online" : "Offline") : "—",
      "cc-stat__value" + (ag.bridgeOnline ? " is-accent" : ""));
    setText("deep-bridge-hint", agentsData
      ? "bridgeOnline: " + (ag.bridgeOnline ? "true" : "false") : "Agents endpoint unavailable");
    var pNames = {
      gemini: "Gemini", groq: "Groq", anthropic: "Anthropic",
      opencodeGo: "OpenCode Go", notrack: "NoTrack"
    };
    var pObj = ag.providers || {};
    var configured = Object.keys(pNames).filter(function (k) { return !!pObj[k]; }).map(function (k) { return pNames[k]; });
    setText("deep-providers", agentsData ? configured.length + " / " + Object.keys(pNames).length : "—");
    setText("deep-providers-hint", agentsData
      ? (configured.length ? configured.join(" · ") : "no providers configured") + " · key presence only"
      : "Agents endpoint unavailable");
    var agentList = Array.isArray(ag.agents) ? ag.agents : [];
    var onlineCount = agentList.filter(function (a) { return !!a.online; }).length;
    setText("deep-agent-count", agentList.length
      ? onlineCount + " / " + agentList.length + " online" : "unavailable", "cc-pill cc-pill--muted");
    if (el("deep-agent-strip")) {
      el("deep-agent-strip").innerHTML = agentList.length
        ? agentList.map(function (a) {
            return '<span class="cc-sublink" title="' + esc(a.role || "") + '">' +
              '<span class="cc-pill cc-pill--' + (a.online ? "ok" : "muted") + '">●</span> ' +
              esc(a.label || a.id) + "</span>";
          }).join("")
        : empty("Agent status unavailable.");
    }

    /* ---------------- Central Brain ---------------- */
    setText("cc-brain-event-count", events.length ? events.length + " events" : "no events", "cc-pill cc-pill--muted");
    el("cc-brain-events").innerHTML = events.length
      ? events.slice(0, 12).map(function (ev) {
          return row(
            "<strong>" + esc(AGENT_LABEL[String(ev.agent)] || ev.agent) + "</strong> — " + esc(ev.text || ""),
            fmtTime(ev.at) + (typeof ev.ms === "number" ? " · " + ev.ms + " ms" : ""),
            ev.ok ? pill("ok", "ok") : pill("failed", "bad")
          );
        }).join("")
      : empty("No hunter events since restart. The event buffer is in memory by design.");

    var watcherRows = [];
    if (watcher) {
      watcherRows.push(row("Market", watcher.marketOpen ? "Open" : "Closed", pill(watcher.marketOpen ? "open" : "closed", watcher.marketOpen ? "ok" : "muted")));
      watcherRows.push(row("Watching", Array.isArray(watcher.watching) && watcher.watching.length ? watcher.watching.join(", ") : "No markets configured", pill(String(watcher.watching ? watcher.watching.length : 0) + " markets", "muted")));
      watcherRows.push(row("Last tick", fmtTime(watcher.lastTickAt), pill("H1 · " + (watcher.intervalMinutes || 30) + "m", "muted")));
      watcherRows.push(row("Calls today", String(watcher.callsToday || 0) + " / " + String(watcher.maxCallsPerDay || 0), ""));
      if (watcher.lastError) watcherRows.push(row("Last error", esc(watcher.lastError), pill("error", "bad")));
    }
    el("cc-brain-watcher").innerHTML = watcher ? watcherRows.join("") : empty("Watcher endpoint unavailable.");

    var providerRows = [
      ["gemini", "Gemini"], ["groq", "Groq (Warden fallback)"],
      ["anthropic", "Anthropic"], ["opencodeGo", "OpenCode Go"], ["notrack", "NoTrack"]
    ].map(function (p) {
      var on = !!(providers && providers[p[0]]);
      return row(p[1], "", pill(on ? "configured" : "off", on ? "ok" : "muted"));
    });
    el("cc-brain-providers").innerHTML = providerRows.join("") +
      '<div class="cc-note">Key presence only. No key values are ever sent to the browser.</div>';

    /* ---------------- Hunters ---------------- */
    statusPill("hs-001", operatorReady ? "Available" : "Unknown", operatorReady ? "ok" : "bad");
    lastActivity("hl-001", events, "001", "No operator event since restart.");

    statusPill("hs-002", "Scheduled", "info");
    lastActivity("hl-002", events, "002", "No Intel brief since restart.");

    statusPill("hs-003", "Standby", "muted");
    lastActivity("hl-003", events, "003", "No fallback takeover since restart.");

    statusPill("hs-004", watcherActive ? "Watching" : "Idle", watcherActive ? "ok" : "warn");
    lastActivity("hl-004", events, "004", watcher && watcher.lastTickAt ? "Last tick " + fmtTime(watcher.lastTickAt) : "No watcher tick since restart.");

    statusPill("hs-q2", q2Ready ? "Active" : "No provider", q2Ready ? "ok" : "bad");
    lastActivity("hl-q2", events, "q2", "On demand. No Q2 event since restart.");

    statusPill("hs-q3", "Disabled", "warn");
    lastActivity("hl-q3", events, "q3", "Disabled by policy. No scan-explainer requests are served.");
    lastActivity("hl-p1", events, "p1", "No P1 digest event since restart.");

    /* ---------------- Activity ---------------- */
    setText("cc-audit-count", audit ? audit.length + " entries" : "unavailable", "cc-pill cc-pill--muted");
    el("cc-audit-list").innerHTML = audit && audit.length
      ? audit.slice(0, 10).map(function (a) {
          return row(
            "<strong>" + esc(a.action || "action") + "</strong>" + (a.detail ? " — " + esc(String(a.detail).slice(0, 90)) : ""),
            esc(a.actor_email || "—") + " · " + fmtTime(a.created_at),
            ""
          );
        }).join("")
      : empty(audit ? "No audit entries yet." : "Audit log unavailable. Has supabase/admin_audit_log.sql been run?");

    /* ---------------- Users ---------------- */
    setText("cc-users-total", stats && typeof stats.totalUsers === "number" ? String(stats.totalUsers) : "—", "cc-stat__value");
    setText("cc-users-paying", stats && typeof stats.payingUsers === "number" ? String(stats.payingUsers) : "—", "cc-stat__value is-accent");

    /* ---------------- Payments ---------------- */
    setText("cc-orders-pending", String(pendingOrders.length), "cc-stat__value" + (pendingOrders.length ? " is-warn" : ""));
    setText("cc-buyers-count", stats && typeof stats.payingUsers === "number" ? String(stats.payingUsers) : "—", "cc-stat__value is-accent");
    var payChecks = checks.filter(function (c) { return /payment/i.test(c.name || ""); });
    el("cc-pay-checks").innerHTML = payChecks.length
      ? payChecks.map(function (c) { return row(esc(c.name), esc(c.detail || ""), pill(c.ok ? "ok" : "failing", c.ok ? "ok" : "bad")); }).join("")
      : empty("Payment checks not reported by the health endpoint.");

    /* ---------------- Intelligence ---------------- */
    var perDay = brain && brain.money && Array.isArray(brain.money.perDay) ? brain.money.perDay : [];
    var scans14 = brain && brain.money && typeof brain.money.scans14 === "number" ? brain.money.scans14 : null;
    setText("cc-intel-scans14", scans14 === null ? "—" : String(scans14), "cc-stat__value");
    if (el("cc-intel-bars")) {
      if (perDay.length) {
        var max = Math.max.apply(null, perDay.map(function (d) { return Number(d.scans) || 0; }).concat([1]));
        el("cc-intel-bars").innerHTML = perDay.map(function (d) {
          var h = Math.max(4, Math.round(((Number(d.scans) || 0) / max) * 100));
          var label = String(d.day || "").slice(5);
          return '<div class="cc-bars__bar" style="height:' + h + '%"><span>' + esc(label) + "</span></div>";
        }).join("");
      } else {
        el("cc-intel-bars").innerHTML = empty("No scan days available yet.");
      }
    }
    var topPairs = brain && brain.money && Array.isArray(brain.money.topPairs) ? brain.money.topPairs : [];
    el("cc-intel-pairs").innerHTML = topPairs.length
      ? topPairs.slice(0, 4).map(function (p) {
          return row(esc(p.symbol || p.pair || "market"), "", '<span class="cc-mono">' + esc(String(p.scans || 0)) + "</span>");
        }).join("")
      : empty("Top markets not available from the money snapshot.");

    /* ---------------- Support ---------------- */
    setText("cc-support-open", String(openSupport.length), "cc-stat__value" + (openSupport.length ? " is-warn" : ""));
    el("cc-support-list").innerHTML = openSupport.length
      ? openSupport.slice(0, 4).map(function (m) {
          return row(
            esc(String(m.message || "").slice(0, 80)),
            esc(displayEmail(m.email)) + " · " + fmtTime(m.created_at),
            pill("open", "warn")
          );
        }).join("")
      : empty(messages ? "No open support messages." : "Support endpoint unavailable.");

    /* ---------------- Settings ---------------- */
    el("cc-settings-health").innerHTML = checks.length
      ? checks.map(function (c) { return row(esc(c.name), esc(c.detail || ""), pill(c.ok ? "ok" : "failing", c.ok ? "ok" : "bad")); }).join("")
      : empty("Health endpoint unavailable.");
    var aiFlags = (truth && truth.ai) || {};
    var aiRows = [
      ["Gemini", aiFlags.gemini], ["Groq", aiFlags.groq], ["Anthropic", aiFlags.anthropic],
      ["OpenCode Go", aiFlags.opencodeGo], ["NoTrack", aiFlags.notrack]
    ].map(function (p) {
      return row(p[0], "", pill(p[1] ? "present" : "missing", p[1] ? "ok" : "muted"));
    });
    el("cc-settings-ai").innerHTML = aiRows.join("") +
      '<div class="cc-note">Presence only, read from /api/admin/truth. Key values are never exposed.</div>';
  }

  function statusPillFor(status) {
    if (status === "running") return pill("running", "info");
    if (status === "done") return pill("done", "ok");
    return pill("idle", "muted");
  }

  function renderJobs(jobsRes, eventsRes) {
    var jobs = jobsRes && jobsRes.ok && jobsRes.data && Array.isArray(jobsRes.data.jobs) ? jobsRes.data.jobs : null;
    var events = eventsRes && eventsRes.ok && eventsRes.data && Array.isArray(eventsRes.data.events) ? eventsRes.data.events : null;

    setText("jobs-count", jobs ? jobs.length + " jobs" : "unavailable", "cc-pill cc-pill--muted");
    if (el("jobs-list")) {
      el("jobs-list").innerHTML = jobs && jobs.length
        ? jobs.map(function (j) {
            var badge = '<span class="cc-pill cc-pill--muted cc-mono">' + esc(j.agent) + "</span>";
            var perms = Array.isArray(j.permissions) && j.permissions.length ? j.permissions.join(", ") : "none";
            return '<div class="cc-row"><div class="cc-row__main">' +
              '<div class="cc-row__title">' + badge + " " + esc(j.name ? j.name + " · " + (j.title || j.id) : (j.title || j.id)) + "</div>" +
              '<div class="cc-row__meta">Role: ' + esc(j.role || "—") + " · Permissions: " + esc(perms) + "</div>" +
              '<div class="cc-row__meta">' + esc(j.description || "") + "</div>" +
              '<div class="cc-row__meta">Last run: ' + esc(j.lastRun ? relTime(j.lastRun) : "—") +
              " (" + esc(fmtTime(j.lastRun)) + ") · Duration: " + esc(fmtMs(j.durationMs)) +
              " · Next: " + esc(j.nextRun || "—") + " · Source: " + esc(j.source || "—") + "</div>" +
              '<div class="cc-row__meta">Last result: ' + esc(j.lastResult || "No activity yet") + "</div>" +
              "</div>" + '<div class="cc-row__side">' + statusPillFor(j.status) + "</div></div>";
          }).join("")
        : empty(jobs ? "No jobs defined." : "Job board unavailable.");
    }

    setText("jobs-events-count", events ? events.length + " events" : "unavailable", "cc-pill cc-pill--muted");
    if (el("jobs-events-list")) {
      el("jobs-events-list").innerHTML = events && events.length
        ? events.map(function (ev) {
            var dot = '<span class="cc-pill cc-pill--' + (ev.ok ? "ok" : "bad") + '">● ' + (ev.ok ? "ok" : "fail") + "</span>";
            return row(
              dot + " <strong>" + esc(AGENT_LABEL[String(ev.agent)] || ev.agent || "system") + "</strong> — " + esc(ev.text || ""),
              esc(fmtTime(ev.at)) + " (" + esc(relTime(ev.at)) + ") · " + esc(ev.at || "") + " · Duration: " + esc(fmtMs(ev.ms)),
              ""
            );
          }).join("")
        : empty(events ? "No agent events since restart." : "Activity feed unavailable.");
    }
  }

  // Refetches both /api/admin/agent-jobs and /api/admin/agent-events.
  function loadJobs() {
    var auth = window.__adminAuthHeader;
    if (!auth) return false;
    Promise.all([
      api("/api/admin/agent-jobs", auth),
      api("/api/admin/agent-events", auth)
    ]).then(function (results) {
      try {
        renderJobs(results[0], results[1]);
      } catch (err) {
        if (window.console && console.warn) console.warn("Agent jobs render:", err);
      }
    });
    return true;
  }

  function start() {
    var auth = window.__adminAuthHeader;
    if (!auth) return false;
    loadJobs();
    Promise.all([
      api("/api/brain", auth),
      api("/api/admin/health", auth),
      api("/api/admin/orders", auth),
      api("/api/admin/support", auth),
      api("/api/admin/stats", auth),
      api("/api/admin/truth", auth),
      api("/api/admin/audit-log", auth),
      api("/api/admin/agent-events", auth),
      api("/api/admin/agents", auth),
      api("/api/health")
    ]).then(function (results) {
      try {
        render.apply(null, results);
      } catch (err) {
        if (window.console && console.warn) console.warn("Command Center render:", err);
      }
    });
    return true;
  }

  var jobsRefreshBtn = el("s-jobs-refresh");
  if (jobsRefreshBtn) jobsRefreshBtn.addEventListener("click", loadJobs);

  window.__ccRefresh = start;
  window.__jobsRefresh = loadJobs;

  var tries = 0;
  var timer = setInterval(function () {
    tries += 1;
    if (start()) {
      clearInterval(timer);
    } else if (tries > 120) {
      clearInterval(timer);
    }
  }, 250);
})();
