/* ==========================================================================
   Vertex Command Center — error feed + agent 004 intrusion watch
   Reads /api/admin/errors and /api/admin/intrusions, and wires the KICK and
   auto-kick controls. Owner-gated endpoints only; no new auth bypass.
   ========================================================================== */
(function () {
  "use strict";

  function el(id) { return document.getElementById(id); }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function fmtTime(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleString(undefined, {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit"
    });
  }

  function api(path, auth, options) {
    var cfg = Object.assign({ headers: auth || {}, signal: AbortSignal.timeout(15000) }, options || {});
    cfg.headers = Object.assign({}, auth || {}, (options && options.headers) || {});
    return fetch(path, cfg)
      .then(function (res) {
        return res.json().catch(function () { return null; }).then(function (data) {
          return { ok: res.ok, status: res.status, data: data };
        });
      })
      .catch(function (err) {
        return { ok: false, status: 0, data: null, error: err && err.message };
      });
  }

  function setPill(id, text, kind) {
    var node = el(id);
    if (!node) return;
    node.textContent = text;
    node.className = "cc-pill cc-pill--" + kind;
  }

  function levelPill(level) {
    var kind = level === "error" ? "bad" : level === "warn" ? "warn" : "info";
    return '<span class="cc-pill cc-pill--' + kind + '">' + esc(level || "error") + "</span>";
  }

  function actionPill(action) {
    var a = String(action || "logged");
    if (a === "KICK" || a === "AUTO-KICK") return '<span class="cc-pill cc-pill--bad">' + esc(a) + "</span>";
    if (a === "DENIED") return '<span class="cc-pill cc-pill--warn">' + esc(a) + "</span>";
    return '<span class="cc-pill cc-pill--muted">' + esc(a) + "</span>";
  }

  function loadErrors() {
    var auth = window.__adminAuthHeader;
    if (!auth) return false;
    api("/api/admin/errors", auth).then(function (res) {
      var items = res.ok && res.data && Array.isArray(res.data.errors) ? res.data.errors : null;
      setPill("errors-count", items ? items.length + " errors" : "unavailable", "muted");
      var body = el("errors-tbody");
      if (!body) return;
      body.innerHTML = items && items.length
        ? items.map(function (e) {
            return "<tr>" +
              '<td data-label="Time" class="cc-mono">' + esc(fmtTime(e.at)) + "</td>" +
              '<td data-label="Level">' + levelPill(e.level) + "</td>" +
              '<td data-label="Source">' + esc(e.source || "—") + "</td>" +
              '<td data-label="Message">' + esc(e.message || "—") + "</td>" +
              "</tr>";
          }).join("")
        : '<tr><td colspan="4"><div class="cc-empty">' + (items ? "No errors logged since restart." : "Error feed unavailable.") + "</div></td></tr>";
    });
    return true;
  }

  var autoKickOn = true;

  function renderAutoKick(on) {
    autoKickOn = Boolean(on);
    var btn = el("auto-kick-toggle");
    if (btn) btn.textContent = "Auto-kick: " + (autoKickOn ? "ON" : "OFF");
    setPill("auto-kick-state", autoKickOn ? "ON" : "OFF", autoKickOn ? "ok" : "muted");
  }

  function loadIntrusions() {
    var auth = window.__adminAuthHeader;
    if (!auth) return false;
    api("/api/admin/intrusions", auth).then(function (res) {
      var data = res.ok && res.data ? res.data : null;
      var items = data && Array.isArray(data.intrusions) ? data.intrusions : null;
      setPill("intrusions-count", items ? items.length + " intrusions" : "unavailable", "muted");
      if (data && typeof data.autoKick === "boolean") renderAutoKick(data.autoKick);
      var body = el("intrusions-tbody");
      if (!body) return;
      body.innerHTML = items && items.length
        ? items.map(function (i) {
            return "<tr>" +
              '<td data-label="User">' + esc(i.user || "anonymous") + "</td>" +
              '<td data-label="IP" class="cc-mono">' + esc(i.ip || "—") + "</td>" +
              '<td data-label="Route">' + esc(i.route || "—") + "</td>" +
              '<td data-label="Reason">' + esc(i.reason || "—") + "</td>" +
              '<td data-label="Time" class="cc-mono">' + esc(fmtTime(i.at)) + "</td>" +
              '<td data-label="Action">' + actionPill(i.action) +
                (i.action === "KICK" || i.action === "AUTO-KICK"
                  ? ""
                  : ' <button type="button" class="cc-btn cc-btn--ghost" data-kick-id="' + esc(i.id) + '">KICK</button>') +
              "</td>" +
              "</tr>";
          }).join("")
        : '<tr><td colspan="6"><div class="cc-empty">' + (items ? "No intrusions since restart." : "Intrusion feed unavailable.") + "</div></td></tr>";
    });
    return true;
  }

  function kick(id) {
    var auth = window.__adminAuthHeader;
    if (!auth || !id) return;
    api("/api/admin/intrusions/" + encodeURIComponent(id) + "/kick", auth, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    }).then(loadIntrusions);
  }

  function toggleAutoKick() {
    var auth = window.__adminAuthHeader;
    if (!auth) return;
    api("/api/admin/intrusions/auto-kick", auth, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !autoKickOn })
    }).then(function (res) {
      if (res.ok && res.data && typeof res.data.autoKick === "boolean") renderAutoKick(res.data.autoKick);
      loadIntrusions();
    });
  }

  var errorsBtn = el("s-errors-refresh");
  if (errorsBtn) errorsBtn.addEventListener("click", loadErrors);
  var intrusionsBtn = el("s-intrusions-refresh");
  if (intrusionsBtn) intrusionsBtn.addEventListener("click", loadIntrusions);
  var toggleBtn = el("auto-kick-toggle");
  if (toggleBtn) toggleBtn.addEventListener("click", toggleAutoKick);
  var intrusionsBody = el("intrusions-tbody");
  if (intrusionsBody) {
    intrusionsBody.addEventListener("click", function (e) {
      var btn = e.target && e.target.closest ? e.target.closest("button[data-kick-id]") : null;
      if (btn) kick(btn.getAttribute("data-kick-id"));
    });
  }

  window.__errorsRefresh = loadErrors;
  window.__intrusionsRefresh = loadIntrusions;

  var tries = 0;
  var timer = setInterval(function () {
    tries += 1;
    if (loadErrors() && loadIntrusions()) {
      clearInterval(timer);
    } else if (tries > 120) {
      clearInterval(timer);
    }
  }, 250);
})();
