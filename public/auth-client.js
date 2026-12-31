// Shared Supabase wiring for every page.
//
// Load order on a page: the supabase-js CDN script, then /config.js (written
// by the server from .env), then this file. It exposes window.Auth.

(() => {
  "use strict";

  const cfg = window.APP_CONFIG || {};

  // Why accounts are unavailable, so each page can say the right thing:
  //   "config"     /config.js did not load (server down or unreachable)
  //   "keys"       the server has no valid Supabase keys yet
  //   "library"    the supabase-js script did not load (offline, blocked)
  //   "client"     supabase-js refused the settings
  // Backed by sessionStorage by default — closing the tab/browser clears it
  // and the next visit asks for your details again. If "Remember me" was
  // checked at login (REMEMBER_KEY set in localStorage, which persists
  // across browser restarts on its own), reads/writes go to localStorage
  // instead so the session survives a full restart. The flag has to live in
  // localStorage (not sessionStorage) for this to actually work — it's the
  // one thing that has to outlive the session storage it's switching to.
  const REMEMBER_KEY = "vertex_remember_me";
  function remembering() {
    try {
      return localStorage.getItem(REMEMBER_KEY) === "1";
    } catch {
      return false;
    }
  }
  const dualStorage = {
    getItem(key) {
      try {
        return remembering() ? localStorage.getItem(key) : sessionStorage.getItem(key);
      } catch {
        return null;
      }
    },
    setItem(key, value) {
      try {
        if (remembering()) {
          localStorage.setItem(key, value);
          sessionStorage.removeItem(key);
        } else {
          sessionStorage.setItem(key, value);
          localStorage.removeItem(key);
        }
      } catch { /* storage unavailable (private mode etc.) */ }
    },
    removeItem(key) {
      try {
        localStorage.removeItem(key);
        sessionStorage.removeItem(key);
      } catch { /* ignore */ }
    }
  };

  let client = null;
  let reason = null;
  if (!window.APP_CONFIG) reason = "config";
  else if (!cfg.ready) reason = "keys";
  else if (!window.supabase) reason = "library";
  else {
    try {
      client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storage: dualStorage }
      });
    } catch {
      reason = "client";
    }
  }

  // Text for the setup notice when the cause is not the usual "keys not added
  // yet" case. Returns null for that case: the page keeps its own wording.
  function problemMessage() {
    if (reason === "config") return "Could not load the site settings. Refresh the page and make sure the server is running.";
    if (reason === "library") return "Could not load the sign in tools. Check your internet connection and refresh the page.";
    if (reason === "client") return "Accounts could not start. Check SUPABASE_URL in server/.env and restart.";
    return null;
  }

  // Only same-site relative paths, so ?next= cannot send people off to
  // another domain after they log in.
  function safeNext(value, fallback = "/app") {
    return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")
      ? value
      : fallback;
  }

  // --- SessionGuard (permanent mobile-session hardening) -------------------
  // Researched failure modes (Supabase docs/GitHub issues, Dec 2026): a failed
  // auto-refresh can DELETE the stored session even while the access token is
  // still valid; multi-tab refresh rotation can revoke the family; mobile
  // browsers evict sessionStorage. The guard therefore:
  //   1. keeps a shadow backup of the last good session (sessionStorage
  //      always; localStorage only when Remember-me is on, respecting the
  //      user's session-only choice),
  //   2. proactively refreshes when the tab regains focus/visibility and the
  //      token is within 2 minutes of expiry (instead of discovering expiry
  //      mid-scan),
  //   3. recovers from either store + the shadow backup (recoverStoredSession),
  //   4. records a token-free diagnostic code for support ("auth_diag").
  const BACKUP_KEY = "vertex_session_backup";
  const DIAG_KEY = "vertex_auth_diag";

  function recordDiag(code) {
    try { localStorage.setItem(DIAG_KEY, JSON.stringify({ code: String(code).slice(0, 60), at: new Date().toISOString() })); } catch { /* ignore */ }
  }

  function backupSession(sess) {
    if (!sess || !sess.access_token || !sess.refresh_token) return;
    const payload = JSON.stringify({ access_token: sess.access_token, refresh_token: sess.refresh_token, expires_at: sess.expires_at || null });
    try { sessionStorage.setItem(BACKUP_KEY, payload); } catch { /* ignore */ }
    try { if (remembering()) localStorage.setItem(BACKUP_KEY, payload); } catch { /* ignore */ }
  }

  function clearBackup() {
    try { sessionStorage.removeItem(BACKUP_KEY); } catch { /* ignore */ }
    try { localStorage.removeItem(BACKUP_KEY); } catch { /* ignore */ }
  }

  let _guardWired = false;
  function wireSessionGuard() {
    if (_guardWired || !client) return;
    _guardWired = true;
    try {
      client.auth.onAuthStateChange((event, session) => {
        if ((event === "SIGNED_IN" || event === "TOKEN_REFRESHED") && session) backupSession(session);
        if (event === "SIGNED_OUT") { clearBackup(); recordDiag("signed_out"); }
      });
    } catch { /* guard is best-effort; recovery paths below still work */ }
    const maybeRefresh = async () => {
      try {
        const { data } = await client.auth.getSession();
        const sess = data && data.session;
        if (!sess) { recordDiag("focus_no_session"); return; }
        backupSession(sess);
        const expiresMs = Number(sess.expires_at || 0) * 1000;
        if (expiresMs && expiresMs - Date.now() < 120000) {
          const refreshed = await client.auth.refreshSession().catch(() => null);
          if (refreshed && refreshed.data && refreshed.data.session) backupSession(refreshed.data.session);
          else recordDiag("focus_refresh_failed");
        }
      } catch { recordDiag("focus_check_failed"); }
    };
    try {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") maybeRefresh();
      });
      window.addEventListener("focus", maybeRefresh);
      window.addEventListener("pageshow", maybeRefresh);
    } catch { /* ignore */ }
  }

  // Cross-storage recovery: dualStorage only READS from the store selected
  // by the Remember-me flag. If the flag and the stored session disagree
  // (flag cleared, tab/sessionStorage quirks on mobile, login in another tab
  // with Remember on), supabase-js sees nothing even though a valid session
  // sits in the other store. Scan both stores for a stored session and let
  // supabase-js adopt it via setSession (which also refreshes as needed).
  async function recoverStoredSession() {
    const stores = [];
    try { stores.push(localStorage); } catch { /* ignore */ }
    try { stores.push(sessionStorage); } catch { /* ignore */ }
    for (const store of stores) {
      let keys = [];
      try { keys = Object.keys(store).filter((k) => /auth-token/i.test(k) || k === BACKUP_KEY); } catch { continue; }
      for (const k of keys) {
        let parsed = null;
        try { parsed = JSON.parse(store.getItem(k) || ""); } catch { continue; }
        const sess = Array.isArray(parsed) ? parsed[0] : parsed;
        if (sess && sess.access_token && sess.refresh_token) {
          try {
            const { data } = await client.auth.setSession({ access_token: sess.access_token, refresh_token: sess.refresh_token });
            if (data && data.session) return data.session;
          } catch { /* try the next candidate */ }
        }
      }
    }
    return null;
  }

  async function getSession() {
    if (!client) return null;
    try {
      const { data } = await client.auth.getSession();
      if (data && data.session) return data.session;
    } catch {
      return null;
    }
    // No session in the active store: try recovering one from the other
    // store before declaring the user logged out.
    try {
      return await recoverStoredSession();
    } catch {
      return null;
    }
  }

  // Supabase's own messages are written for developers. Turn the common ones
  // into something a customer understands.
  function friendlyError(error) {
    const msg = (error && error.message) || "";
    if (/invalid login credentials/i.test(msg)) return "Email or password is incorrect.";
    if (/email not confirmed/i.test(msg)) return "Please confirm your email first. The link is in your inbox.";
    if (/already registered|already been registered/i.test(msg)) return "An account with that email already exists. Log in instead.";
    if (/password should be at least/i.test(msg)) return "Password must be at least 8 characters.";
    if (/rate limit|too many/i.test(msg)) return "Too many attempts. Please wait a minute and try again.";
    if (/unable to validate email|invalid email/i.test(msg)) return "Please enter a valid email address.";
    if (/failed to fetch|network/i.test(msg)) return "Could not reach the server. Check your connection and try again.";
    return msg || "Something went wrong. Please try again.";
  }

  // True while a log out is in progress, so a page does not also treat the
  // SIGNED_OUT event as "kicked out" and race the redirect to the home page.
  let signingOut = false;

  // Forget the session in this browser only, without asking the server. Used
  // when the server has already rejected the token.
  async function clearSession() {
    clearBackup();
    if (!client) return;
    try {
      await client.auth.signOut({ scope: "local" });
    } catch { /* nothing more to do */ }
    try { localStorage.removeItem(REMEMBER_KEY); } catch { /* ignore */ }
  }

  async function signOut() {
    signingOut = true;
    if (client) {
      try {
        const { error } = await client.auth.signOut();
        // If Supabase could not be reached, the session would stay in the
        // browser and the user would look logged in. Clear it locally.
        if (error) await clearSession();
      } catch {
        await clearSession();
      }
    }
    try { localStorage.removeItem(REMEMBER_KEY); } catch { /* ignore */ }
    window.location.href = "/";
  }

  // Call before signInWithPassword so the session Supabase writes during
  // sign-in lands in the right storage from the start — set(true) only
  // changes where things are written, it never moves a session that's
  // already in the other store.
  function setRememberMe(remember) {
    try {
      if (remember) localStorage.setItem(REMEMBER_KEY, "1");
      else localStorage.removeItem(REMEMBER_KEY);
    } catch { /* ignore */ }
  }

  wireSessionGuard();

  window.Auth = {
    client,
    ready: Boolean(client),
    reason,
    problemMessage,
    getSession,
    recoverStoredSession,
    safeNext,
    friendlyError,
    signOut,
    clearSession,
    setRememberMe,
    isSigningOut: () => signingOut
  };

})();
