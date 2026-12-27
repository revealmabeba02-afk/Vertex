/* Vertex Command - shared owner session helper.
 *
 * Keeps the existing localStorage keys:
 *   vx_command_token   - Supabase access token
 *   vx_command_refresh - Supabase refresh token (new; enables renewal)
 *
 * - Refreshes the access token before it expires (or after a 401) using the
 *   Supabase refresh-token grant, then retries the request once.
 * - Clears the session and sends the owner to /command/login when the
 *   session cannot be renewed.
 * - Exposes window.VertexCommandAuth.api(path, opts) for every Command page.
 */
(function () {
  "use strict";

  var TOKEN_KEY = "vx_command_token";
  var REFRESH_KEY = "vx_command_refresh";
  var REFRESH_MARGIN_MS = 30000;
  var configPromise = null;
  var refreshPromise = null;

  function getToken() {
    try { return localStorage.getItem(TOKEN_KEY) || ""; } catch (_) { return ""; }
  }

  function getRefreshToken() {
    try { return localStorage.getItem(REFRESH_KEY) || ""; } catch (_) { return ""; }
  }

  function setSession(session) {
    if (!session || !session.access_token) return;
    try {
      localStorage.setItem(TOKEN_KEY, session.access_token);
      if (session.refresh_token) localStorage.setItem(REFRESH_KEY, session.refresh_token);
    } catch (_) {}
  }

  function clearSession() {
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(REFRESH_KEY);
    } catch (_) {}
  }

  function hasSession() {
    return Boolean(getToken() || getRefreshToken());
  }

  function decodeExpiry(token) {
    try {
      var parts = String(token || "").split(".");
      if (parts.length < 2) return 0;
      var b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4) b64 += "=";
      var payload = JSON.parse(atob(b64));
      return payload && payload.exp ? Number(payload.exp) * 1000 : 0;
    } catch (_) {
      return 0;
    }
  }

  function isExpiring(token) {
    var exp = decodeExpiry(token);
    if (!exp) return true;
    return exp - Date.now() < REFRESH_MARGIN_MS;
  }

  function loadConfig() {
    if (!configPromise) {
      configPromise = fetch("/config.js", { cache: "no-store" })
        .then(function (r) { return r.text(); })
        .then(function (text) {
          var m = text.match(/window\.APP_CONFIG\s*=\s*(\{[\s\S]*\})/);
          return m ? JSON.parse(m[1]) : null;
        })
        .catch(function () { configPromise = null; return null; });
    }
    return configPromise;
  }

  function refreshSession() {
    if (refreshPromise) return refreshPromise;
    var refresh = getRefreshToken();
    if (!refresh) return Promise.resolve(null);
    refreshPromise = loadConfig()
      .then(function (cfg) {
        if (!cfg || !cfg.supabaseUrl || !cfg.supabaseAnonKey) return null;
        return fetch(String(cfg.supabaseUrl).replace(/\/+$/, "") + "/auth/v1/token?grant_type=refresh_token", {
          method: "POST",
          headers: { "Content-Type": "application/json", apikey: cfg.supabaseAnonKey },
          body: JSON.stringify({ refresh_token: refresh })
        }).then(function (r) {
          if (!r.ok) return null;
          return r.json();
        });
      })
      .then(function (data) {
        if (!data || !data.access_token) return null;
        setSession(data);
        return data.access_token;
      })
      .catch(function () { return null; })
      .then(function (token) { refreshPromise = null; return token; });
    return refreshPromise;
  }

  function ensureToken() {
    var token = getToken();
    if (token && !isExpiring(token)) return Promise.resolve(token);
    if (getRefreshToken()) {
      return refreshSession().then(function (fresh) {
        if (fresh) return fresh;
        return token && !isExpiring(token) ? token : null;
      });
    }
    return Promise.resolve(token && !isExpiring(token) ? token : null);
  }

  function redirectToLogin() {
    clearSession();
    try {
      if (!/\/command\/login\/?$/.test(window.location.pathname || "")) {
        window.location.replace("/command/login");
      }
    } catch (_) {}
  }

  function api(path, opts) {
    opts = opts || {};
    return ensureToken().then(function (token) {
      if (!token) {
        redirectToLogin();
        throw new Error("Session expired. Please sign in again.");
      }
      function request(t) {
        var headers = {
          "Content-Type": "application/json",
          "X-Requested-With": "XMLHttpRequest",
          "Authorization": "Bearer " + t
        };
        if (opts.headers) {
          Object.keys(opts.headers).forEach(function (k) { headers[k] = opts.headers[k]; });
        }
        return fetch(path, {
          method: opts.method || "GET",
          headers: headers,
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
        });
      }
      return request(token).then(function (r) {
        if (r.status === 401) {
          return refreshSession().then(function (fresh) {
            if (fresh) return request(fresh);
            return r;
          });
        }
        return r;
      }).then(function (r) {
        if (r.status === 401) {
          redirectToLogin();
          throw new Error("Session expired. Please sign in again.");
        }
        if (!r.ok) {
          return r.json().catch(function () { return null; }).then(function (data) {
            throw new Error((data && data.error) || ("Request failed (" + r.status + ")"));
          });
        }
        return r.json();
      });
    });
  }

  // Topbar connection indicator: measured from the real /api/health response,
  // never a hardcoded "Online". Pages render <span id="cmd-conn"> in the
  // topbar; this fills it once per page load.
  function initConnectionStatus() {
    var el = document.getElementById("cmd-conn");
    if (!el) return;
    function paint(color, label) {
      el.innerHTML = '<span class="cmd-status-dot cmd-status-dot--' + color + '"></span> ' + label;
    }
    paint("yellow", "Checking...");
    api("/api/health").then(function (h) {
      if (h && h.ok === true) paint("green", "Backend OK");
      else paint("red", "Backend error");
    }).catch(function () {
      paint("red", "Backend unreachable");
    });
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", initConnectionStatus);
    } else {
      initConnectionStatus();
    }
  }

  window.VertexCommandAuth = {
    TOKEN_KEY: TOKEN_KEY,
    REFRESH_KEY: REFRESH_KEY,
    api: api,
    getToken: getToken,
    getRefreshToken: getRefreshToken,
    setSession: setSession,
    clearSession: clearSession,
    hasSession: hasSession,
    ensureToken: ensureToken,
    refreshSession: refreshSession,
    isExpiring: isExpiring,
    redirectToLogin: redirectToLogin,
    initConnectionStatus: initConnectionStatus
  };
})();
