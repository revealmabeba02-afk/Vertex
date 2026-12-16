(() => {
  "use strict";

  // --------------------------------------------------------------
  // Account. Logged out visitors go to /login and come back here after.
  // This is only for convenience: the server rejects scans without a valid
  // Supabase token regardless of what this page does.
  // --------------------------------------------------------------
  const Auth = window.Auth;
  const root = document.documentElement;

  // True while a scan request is in flight, so a spurious SIGNED_OUT auth
  // event (see onAuthStateChange below) cannot yank the user away from a
  // scan that is actually still running.
  let scanInFlight = false;

  // Durable per-tab scan idempotency key. A retry of the same logical pair or
  // image reuses the key, so the server returns the same charge or stored
  // result instead of charging/running again. Successful scans clear the key.
  const SCAN_REQUEST_KEY = "vertex_scan_request_ids";
  const PAYMENT_CLAIM_KEY = "vertex_payment_claim_ids";
  function getPaymentClaimKey(kind, key) {
    const mapKey = `${kind}:${key}`;
    const now = Date.now();
    try {
      const map = JSON.parse(sessionStorage.getItem(PAYMENT_CLAIM_KEY) || "{}");
      const existing = map[mapKey];
      if (existing && now - Number(existing.at || 0) < 600000) return existing.id;
      const id = typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${now}-${Math.random().toString(16).slice(2)}`;
      map[mapKey] = { id, at: now };
      sessionStorage.setItem(PAYMENT_CLAIM_KEY, JSON.stringify(map));
      return id;
    } catch {
      return typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${now}-${Math.random().toString(16).slice(2)}`;
    }
  }
  function clearPaymentClaimKey(kind, key) {
    try {
      const map = JSON.parse(sessionStorage.getItem(PAYMENT_CLAIM_KEY) || "{}");
      delete map[`${kind}:${key}`];
      sessionStorage.setItem(PAYMENT_CLAIM_KEY, JSON.stringify(map));
    } catch { /* ignore */ }
  }
  function clearScanRequestId(kind, symbol, timeframe, imageFile) {
    const key = imageFile
      ? `image:${timeframe}:${imageFile.name || ""}:${imageFile.size || 0}:${imageFile.lastModified || 0}`
      : `pair:${symbol}:${timeframe}`;
    try {
      const map = JSON.parse(sessionStorage.getItem(SCAN_REQUEST_KEY) || "{}");
      delete map[key];
      sessionStorage.setItem(SCAN_REQUEST_KEY, JSON.stringify(map));
    } catch { /* ignore */ }
  }
  function getScanRequestId(kind, symbol, timeframe, imageFile) {
    const key = imageFile
      ? `image:${timeframe}:${imageFile.name || ""}:${imageFile.size || 0}:${imageFile.lastModified || 0}`
      : `pair:${symbol}:${timeframe}`;
    const ttl = 20 * 60 * 1000;
    const now = Date.now();
    try {
      const map = JSON.parse(sessionStorage.getItem(SCAN_REQUEST_KEY) || "{}");
      const existing = map[key];
      if (existing && now - Number(existing.at || 0) < ttl) return existing.id;
      const id = typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${now}-${Math.random().toString(16).slice(2)}`;
      map[key] = { id, at: now };
      for (const k of Object.keys(map)) {
        if (now - Number(map[k]?.at || 0) >= 20 * 60 * 1000) delete map[k];
      }
      sessionStorage.setItem(SCAN_REQUEST_KEY, JSON.stringify(map));
      return id;
    } catch {
      return typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${now}-${Math.random().toString(16).slice(2)}`;
    }
  }

  // app.html hides the page (class "auth-check") until the session has been
  // checked, so a logged out visitor never sees the scanner flash up before
  // the redirect. It is revealed here, or by a timeout in app.html.
  const revealPage = () => root.classList.remove("auth-check");
  const toLogin = () => location.replace("/login?next=" + encodeURIComponent("/app" + location.hash));

  // --------------------------------------------------------------
  // First-time onboarding tour: a short spotlight sequence shown once per
  // device, pointing out the symbol field, timeframe, scan button and the
  // sidebar. Shown only once ever (localStorage flag) and only after the
  // page's own auth check has revealed it, so it never flashes over the
  // "checking session" state.
  // --------------------------------------------------------------
  const ONBOARD_KEY = "vertex_onboarded";
  const ONBOARD_STEPS = [
    { selector: "#symbol-input", title: "Pick a pair", body: "Type any pair or symbol — EURUSD, XAUUSD, US30, NAS100 — whatever you trade." },
    { selector: ".scanform", title: "Choose your timeframe", body: "Set the timeframe, then hit scan. Upload a chart screenshot or pick a pair." },
    { selector: "#scan-btn", title: "Get your plan", body: "In seconds you'll get bias, structure, entries, stop loss and take profit — a real trade plan, not just a signal." },
    { selector: ".sidebar, .mobile-topbar", title: "Everything else lives here", body: "History, Credits, Settings and Help are all in the menu. Your free scans reset every day." }
  ];

  function startOnboardTour() {
    const tour = document.getElementById("onboard-tour");
    if (!tour) return;
    let step = 0;

    const stepEl = document.getElementById("onboard-tour-step");
    const titleEl = document.getElementById("onboard-tour-title");
    const bodyEl = document.getElementById("onboard-tour-body");
    const nextBtn = document.getElementById("onboard-tour-next");
    const skipBtn = document.getElementById("onboard-tour-skip");
    const card = tour.querySelector(".onboard-tour__card");

    function finish() {
      tour.hidden = true;
      document.querySelectorAll(".onboard-tour__highlight").forEach((el) => el.classList.remove("onboard-tour__highlight"));
      try { localStorage.setItem(ONBOARD_KEY, "1"); } catch { /* ignore */ }
    }

    function render() {
      document.querySelectorAll(".onboard-tour__highlight").forEach((el) => el.classList.remove("onboard-tour__highlight"));
      const def = ONBOARD_STEPS[step];
      const target = def && document.querySelector(def.selector);

      stepEl.textContent = `Step ${step + 1} of ${ONBOARD_STEPS.length}`;
      titleEl.textContent = def.title;
      bodyEl.textContent = def.body;
      nextBtn.textContent = step === ONBOARD_STEPS.length - 1 ? "Let's go" : "Next";

      if (target) {
        // Scroll it into view behind the dimmed backdrop, but do NOT lift it
        // above the tour. The old z-index 601 highlight put the scanner on top
        // of this card, which is why two screens looked stacked.
        target.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      card.classList.remove("onboard-tour__card--in");
      requestAnimationFrame(() => card.classList.add("onboard-tour__card--in"));
    }

    nextBtn.addEventListener("click", () => {
      step += 1;
      if (step >= ONBOARD_STEPS.length) { finish(); return; }
      render();
    });
    skipBtn.addEventListener("click", finish);

    tour.hidden = false;
    render();
  }

  function maybeStartOnboardTour() {
    try {
      if (localStorage.getItem(ONBOARD_KEY)) return;
    } catch {
      return; // storage blocked — don't force the tour on every load
    }
    setTimeout(startOnboardTour, 600);
  }

  // --------------------------------------------------------------
  // Session clock: which forex sessions are open right now, by UTC hour.
  // Approximate standard hours (doesn't shift for each region's own DST,
  // which is a reasonable trade-off for an at-a-glance widget) —
  // Sydney 22:00-07:00 UTC, Tokyo 00:00-09:00, London 08:00-17:00,
  // New York 13:00-22:00.
  // --------------------------------------------------------------
  function isSessionOpen(name, utcHour) {
    switch (name) {
      case "sydney": return utcHour >= 22 || utcHour < 7;
      case "tokyo": return utcHour >= 0 && utcHour < 9;
      case "london": return utcHour >= 8 && utcHour < 17;
      case "newyork": return utcHour >= 13 && utcHour < 22;
      default: return false;
    }
  }
  function updateSessionClock() {
    const wrap = document.getElementById("session-clock");
    if (!wrap) return;
    const utcHour = new Date().getUTCHours();
    wrap.querySelectorAll(".session-clock__pill").forEach((pill) => {
      const name = pill.dataset.session;
      const open = isSessionOpen(name, utcHour);
      pill.classList.toggle("is-open", open);
    });
  }
  updateSessionClock();
  setInterval(updateSessionClock, 60000);

  // Scan streak badge — best-effort, never blocks anything if it fails.
  async function loadStreak(session) {
    const badge = document.getElementById("streak-badge");
    const valueEl = document.getElementById("streak-value");
    if (!badge || !valueEl || !session) return;
    try {
      const res = await fetch("/api/stats/streak", {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      if (!res.ok) return;
      const data = await res.json();
      const streak = Number(data.streak) || 0;
      if (streak < 2) return; // Not worth bragging about yet.
      valueEl.textContent = String(streak);
      badge.hidden = false;
    } catch {
      // Nice-to-have only.
    }
  }

  // Maintenance mode: a cheap, fail-open check (any error or non-OK response
  // just lets the app load as normal — this must never be what breaks the
  // site). Runs once on load, not blocking the rest of the page's own auth
  // check below.
  fetch("/api/maintenance")
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => { if (data && data.enabled) location.replace("/maintenance"); })
    .catch(() => {});

  if (!Auth.ready) {
    const notice = document.getElementById("setup-notice");
    const message = Auth.problemMessage();
    if (message) notice.textContent = message;
    notice.hidden = false;
    revealPage();
  } else {
    const checkSession = () =>
      Auth.getSession()
        .then((session) => {
          if (!session) return toLogin();
          document.getElementById("account-email").textContent = session.user.email || "";
          const settingsEmailEl = document.getElementById("settings-account-email");
          if (settingsEmailEl) settingsEmailEl.textContent = session.user.email || "—";
          const adminRow = document.getElementById("settings-admin-row");
          if (adminRow && (session.user.email || "").toLowerCase() === "revealmabeba02@gmail.com") {
            adminRow.hidden = false;
          }
          document.getElementById("account").hidden = false;
          revealPage();
          maybeStartOnboardTour();
          loadStreak(session);
        })
        .catch(toLogin);

    checkSession();

    // Back button after logging out can restore this page from the browser's
    // cache without running any code. Check the session again when it does.
    window.addEventListener("pageshow", (e) => {
      if (!e.persisted) return;
      root.classList.add("auth-check");
      checkSession();
    });

    // Signed out in another tab, or the session could not be refreshed.
    // Supabase can also fire this itself during a long-running request (its
    // token refresh timer overlapping the scan) — that is not a real sign
    // out, so it must not interrupt a scan that is already in flight. The
    // scan's own 401 handling (in runScan below) is what actually decides
    // whether the session was rejected.
    Auth.client.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT" && !Auth.isSigningOut() && !scanInFlight) {
        location.replace("/login?next=/app");
      }
    });
  }

  document.getElementById("logout-btn").addEventListener("click", () => Auth.signOut());
  const settingsLogoutBtn = document.getElementById("settings-logout-btn");
  if (settingsLogoutBtn) settingsLogoutBtn.addEventListener("click", () => Auth.signOut());

  // Open admin from a phone. /admin is hidden behind the private-door cookie;
  // this asks the server for that cookie using the owner's existing login, so
  // the Settings button works on a new device without the secret URL. The PIN
  // is still required on the lock screen.
  const settingsAdminBtn = document.getElementById("settings-admin-btn");
  if (settingsAdminBtn) {
    settingsAdminBtn.addEventListener("click", async () => {
      const desc = document.getElementById("settings-admin-desc");
      const original = desc ? desc.textContent : "";
      settingsAdminBtn.disabled = true;
      settingsAdminBtn.textContent = "Opening…";
      if (desc) desc.textContent = "Checking this device…";
      try {
        const session = await Auth.getSession();
        if (!session) return toLogin();
        const res = await fetch("/api/admin/enter", {
          method: "POST",
          headers: { Authorization: `Bearer ${session.access_token}` }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not open the admin.");
        location.href = "/admin";
      } catch (err) {
        settingsAdminBtn.disabled = false;
        settingsAdminBtn.textContent = "Open admin";
        if (desc) desc.textContent = err.message || "Could not open the admin. Try again.";
        setTimeout(() => {
          if (desc) desc.textContent = original;
        }, 6000);
      }
    });
  }

  // Export my data: one JSON file of everything scoped to this account —
  // scans, journal, support and feedback history. Straight from the same
  // authenticated endpoints the app already uses, just bundled together.
  const exportDataBtn = document.getElementById("settings-export-data-btn");
  if (exportDataBtn) {
    exportDataBtn.addEventListener("click", async () => {
      const prevLabel = exportDataBtn.textContent;
      exportDataBtn.disabled = true;
      exportDataBtn.textContent = "Preparing…";
      try {
        const session = await Auth.getSession();
        if (!session) return toLogin();
        const authHeader = { Authorization: `Bearer ${session.access_token}` };
        const [historyRes, journalRes, supportRes, feedbackRes] = await Promise.all([
          fetch("/api/history", { headers: authHeader }).then((r) => (r.ok ? r.json() : { items: [] })).catch(() => ({ items: [] })),
          fetch("/api/journal", { headers: authHeader }).then((r) => (r.ok ? r.json() : { items: [] })).catch(() => ({ items: [] })),
          fetch("/api/support/mine", { headers: authHeader }).then((r) => (r.ok ? r.json() : { messages: [] })).catch(() => ({ messages: [] })),
          fetch("/api/feedback/mine", { headers: authHeader }).then((r) => (r.ok ? r.json() : { messages: [] })).catch(() => ({ messages: [] }))
        ]);
        const bundle = {
          exported_at: new Date().toISOString(),
          account_email: session.user.email || null,
          scan_history: historyRes.items || [],
          trade_journal: journalRes.items || [],
          support_messages: supportRes.messages || [],
          feedback_messages: feedbackRes.messages || []
        };
        const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "vertex-my-data.json";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      } catch {
        // Best-effort — leave the button usable to retry.
      } finally {
        exportDataBtn.disabled = false;
        exportDataBtn.textContent = prevLabel;
      }
    });
  }

  const form = document.getElementById("scan-form");
  const symbolInput = document.getElementById("symbol-input");
  const timeframeSelect = document.getElementById("timeframe-select");
  const scanBtn = document.getElementById("scan-btn");
  const formError = document.getElementById("form-error");
  const scanHudBg = document.getElementById("scan-hud-bg");

  // Scan mode + chart upload (declared here so the submit handler and
  // updateScanBtnState below can see them).
  const scanModeBtns = Array.from(document.querySelectorAll(".scan-mode"));
  const scanPairPanel = document.getElementById("scan-pair-panel");
  const scanImagePanel = document.getElementById("scan-image-panel");
  const scanFallbackNote = document.getElementById("scan-fallback-note");
  const chartInput = document.getElementById("chart-file");
  const chartDropzone = document.getElementById("chart-dropzone");
  const chartEmpty = document.getElementById("chart-dropzone-empty");
  const chartPreviewWrap = document.getElementById("chart-preview-wrap");
  const chartPreview = document.getElementById("chart-preview");
  const chartRemove = document.getElementById("chart-remove");
  const imageModeNote = document.getElementById("image-mode-note");

  const imageScanEnabled = !!(window.APP_CONFIG && window.APP_CONFIG.imageScan);
  let scanMode = "image";
  let chartFile = null;
  let chartPreviewUrl = null;

  const stateEmpty = document.getElementById("state-empty");
  const stateLoading = document.getElementById("state-loading");
  const stateResult = document.getElementById("state-result");
  const stateError = document.getElementById("state-error");
  const scanView = document.getElementById("view-scan");
  const backToScannerBtn = document.getElementById("result-back-to-scanner");
  const errorText = document.getElementById("error-text");
  const retryBtn = document.getElementById("retry-btn");
  const imageFallbackBtn = document.getElementById("image-fallback-btn");
  const scanAgainBtn = document.getElementById("scan-again-btn");

  const scanHudCheckItems = document.querySelectorAll("#scan-hud-checklist .scan-hud__check");

  const outputPanel = document.getElementById("output");
  const tfRadios = document.querySelectorAll('input[name="tf"]');
  const statusEl = document.getElementById("status");
  const statusText = document.getElementById("status-text");

  // --------------------------------------------------------------
  // Timeframe chips drive the (visually hidden) select, which is what the
  // submit and retry code reads.
  // --------------------------------------------------------------
  tfRadios.forEach((radio) => {
    radio.addEventListener("change", () => {
      if (radio.checked) {
        timeframeSelect.value = radio.value;
        clearFormError();
        updateScanBtnState();
      }
    });
  });

  function clearTimeframe() {
    timeframeSelect.value = "";
    tfRadios.forEach((r) => { r.checked = false; });
  }

  // --------------------------------------------------------------
  // Tabs. Driven by the URL hash so the back button, refresh and shared
  // links all land on the right view.
  // --------------------------------------------------------------
  // Declared up here, ahead of applyView() below, because applyView runs
  // immediately on page load — if someone lands directly on #news (a
  // bookmark, a shared link, or just reopening the app on that tab), the
  // News code that reacts to it (startNewsClock, loadNewsCalendar further
  // down this file) needs these to already exist. Having them declared
  // later in the same scope while something that runs this early reaches
  // for them is a ReferenceError (temporal dead zone), which used to crash
  // before the clock or the free-signals count could ever be filled in —
  // that's why News could get stuck showing "--:--:--" and "—".
  const newsList = document.getElementById("news-list");
  const newsEmpty = document.getElementById("news-empty");
  const newsRemainingValue = document.getElementById("news-remaining-value");
  const newsStatus = document.getElementById("news-status");
  const newsClock = document.getElementById("news-clock");
  let newsLoaded = false;
  let newsClockTimer = null;

  const views = {
    scan: document.getElementById("view-scan"),
    watch: document.getElementById("view-watch"),
    credits: document.getElementById("view-credits"),
    news: document.getElementById("view-news"),
    how: document.getElementById("view-how"),
    history: document.getElementById("view-history"),
    journal: document.getElementById("view-journal"),
    "whats-new": document.getElementById("view-whats-new"),
    help: document.getElementById("view-help"),
    settings: document.getElementById("view-settings")
  };
  const tabs = document.querySelectorAll(".navpill[data-view]");
  const HASH_TO_VIEW = { "#credits": "credits", "#watch": "watch", "#news": "news", "#how": "how", "#history": "history", "#journal": "journal", "#whats-new": "whats-new", "#help": "help", "#settings": "settings" };

  // Watch-tab polling state. Declared up here (not next to the Watcher code
  // further down) because showView() below calls stopWatchPolling() on the
  // very first applyView() at page load. With these declared later, that call
  // throws "Cannot access 'watchPoll' before initialization" and the whole
  // script dies on load — which silently killed every listener below it,
  // including the Upload chart and Pick a pair tabs and the Scan button.
  let watchPoll = null;
  let watchBusy = false;

  // Each section should feel like turning to its own page, not a tab
  // crossfading on top of the last one. So the old page fully leaves
  // (fades + slides out) before the new page is shown and slides in —
  // sequential, never both visible at once — unless the person has
  // asked their OS for reduced motion, in which case we just swap.
  const REDUCED_MOTION = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const PAGE_LEAVE_MS = 150;
  // Bumped on every applyView() call. A pending leave-transition timeout
  // only acts if its own token is still the latest one — otherwise a fast
  // double-tap (very normal on mobile) would let a stale timeout finish
  // last and silently override a newer tap, leaving you stuck on the
  // wrong tab. The hash itself (not a locally-held view name) is read when
  // the timeout fires, so it always lands on wherever the user ended up.
  let transitionToken = 0;

  function showView(name) {
    Object.entries(views).forEach(([key, el]) => { el.hidden = key !== name; });
    tabs.forEach((tab) => {
      const active = tab.dataset.view === name;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
    });
    const nextEl = views[name];
    if (nextEl) {
      nextEl.classList.remove("view--leaving");
      nextEl.classList.add("view--entering");
      requestAnimationFrame(() => requestAnimationFrame(() => {
        nextEl.classList.remove("view--entering");
      }));
    }
    window.scrollTo({ top: 0, behavior: "auto" });
    if (name === "history") loadHistory();
    if (name === "watch") { loadWatch(); startWatchPolling(); } else { stopWatchPolling(); }
    if (name === "whats-new") loadWhatsNew();
    if (name === "journal") { loadJournal(); loadBrokerAccount(); }
    if (name === "credits") refreshBalance();
    if (name === "help") { loadHelpHistory(); loadFeedbackHistory(); }
    if (name === "news") { loadNewsCalendar(); startNewsClock(); }
    if (name === "settings") { loadReferral(); loadPreferences(); }
  }

  function applyView() {
    const myToken = ++transitionToken;
    const name = HASH_TO_VIEW[location.hash] || "scan";
    const currentEl = Object.values(views).find((el) => el && !el.hidden);
    const nextEl = views[name];

    if (!currentEl || currentEl === nextEl || REDUCED_MOTION) {
      currentEl && currentEl.classList.remove("view--leaving");
      showView(name);
      return;
    }

    // Jump to the top before the fade starts, not after the swap — so a
    // tab tapped while scrolled down doesn't show the old page jumping to
    // the top mid-animation.
    window.scrollTo({ top: 0, behavior: "auto" });
    currentEl.classList.add("view--leaving");
    setTimeout(() => {
      // A later tap has already taken over — let that one finish instead.
      if (myToken !== transitionToken) return;
      currentEl.classList.remove("view--leaving");
      showView(HASH_TO_VIEW[location.hash] || "scan");
    }, PAGE_LEAVE_MS);
  }

  window.addEventListener("hashchange", applyView);
  applyView();

  // --------------------------------------------------------------
  // Theme: light/dark. The actual theme is applied before paint by an
  // inline script in app.html (reads localStorage directly) so the page
  // never flashes the wrong mode; this just keeps the switch and storage
  // in sync with it.
  // --------------------------------------------------------------
  const THEME_KEY = "vertex-theme";
  const themeToggle = document.getElementById("theme-toggle");

  function setTheme(mode) {
    if (mode === "light") {
      document.documentElement.setAttribute("data-theme", "light");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
    themeToggle.setAttribute("aria-checked", String(mode === "light"));
    try { localStorage.setItem(THEME_KEY, mode); } catch {}
  }

  setTheme(document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark");

  themeToggle.addEventListener("click", () => {
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    setTheme(isLight ? "dark" : "light");
  });

  // --------------------------------------------------------------
  // Accent color: same before-paint pattern as theme (set in app.html's
  // inline script), this just keeps the swatches and storage in sync.
  // --------------------------------------------------------------
  const ACCENT_KEY = "vertex-accent-v2";
  const accentSwatches = document.getElementById("accent-swatches");

  function setAccent(accent) {
    if (accent) {
      document.documentElement.setAttribute("data-accent", accent);
    } else {
      document.documentElement.removeAttribute("data-accent");
    }
    if (accentSwatches) {
      accentSwatches.querySelectorAll(".swatch").forEach((btn) => {
        const match = btn.dataset.accent === accent;
        btn.classList.toggle("is-active", match);
        btn.setAttribute("aria-checked", String(match));
      });
    }
    try { localStorage.setItem(ACCENT_KEY, accent || ""); } catch {}
  }

  if (accentSwatches) {
    setAccent(document.documentElement.getAttribute("data-accent") || "");
    accentSwatches.addEventListener("click", (e) => {
      const btn = e.target.closest(".swatch");
      if (!btn) return;
      setAccent(btn.dataset.accent || "");
    });
  }

  // --------------------------------------------------------------
  // Sidebar: always visible on desktop now (the old collapse button and its
  // top-left reopen hamburger were removed). Clear any "collapsed" state an
  // older build saved, so the menu can't come back hidden with no way to
  // open it again.
  // --------------------------------------------------------------
  try { localStorage.removeItem("vertex-sidebar"); } catch {}
  document.documentElement.removeAttribute("data-sidebar");

  // --------------------------------------------------------------
  // Motivating line under the scan form. One quote at a time, starting
  // from today's date so it stays the same all day, easing to the next
  // every 20 seconds. Decoration only — never blocks the scanner.
  // --------------------------------------------------------------
  const MOTIVATION = [
    ["The market is a device for transferring money from the impatient to the patient.", "Warren Buffett"],
    ["Amateurs think about how much money they can make. Professionals think about how much money they could lose.", "Jack Schwager"],
    ["The goal of a successful trader is to make the best trades. Money is secondary.", "Alexander Elder"],
    ["Risk comes from not knowing what you're doing.", "Warren Buffett"],
    ["Cut your losses quickly, let your profits run.", "David Ricardo"],
    ["If you can't take a small loss, sooner or later you will take the mother of all losses.", "Ed Seykota"],
    ["The elements of good trading are: cutting losses, cutting losses, and cutting losses.", "Ed Seykota"],
    ["In trading, the impossible happens about twice a year.", "Ed Seykota"],
    ["The hard work in trading comes in the preparation. The actual process of trading should be effortless.", "Jack Schwager"],
    ["There is no single market secret to discover, no single correct way to trade.", "Michael Steinhardt"],
    ["Price is what you pay. Value is what you get.", "Warren Buffett"],
    ["Discipline is the bridge between goals and accomplishment.", "Jim Rohn"]
  ];

  function startMotivation() {
    const wrap = document.getElementById("motivation");
    const quoteEl = document.getElementById("motivation-quote");
    const authorEl = document.getElementById("motivation-author");
    if (!wrap || !quoteEl || !authorEl) return;

    const dayOfYear = Math.floor((Date.now() - new Date(new Date().getFullYear(), 0, 0)) / 86400000);
    let index = dayOfYear % MOTIVATION.length;

    function render() {
      const entry = MOTIVATION[index];
      quoteEl.textContent = entry[0];
      authorEl.textContent = entry[1];
    }
    render();

    setInterval(() => {
      wrap.classList.add("is-fading");
      setTimeout(() => {
        index = (index + 1) % MOTIVATION.length;
        render();
        wrap.classList.remove("is-fading");
      }, 450);
    }, 20000);
  }
  startMotivation();

  // --------------------------------------------------------------
  // Mobile nav drawer: the sidebar becomes an off-canvas panel below the
  // 760px breakpoint (see style.css), opened by the hamburger in the
  // slim mobile top bar and closed by the backdrop, a nav tap, or Esc.
  // --------------------------------------------------------------
  const MOBILE_NAV_BREAKPOINT = 760;
  const mobileNavBtn = document.getElementById("mobile-nav-btn");
  const mobileNavBackdrop = document.getElementById("mobile-nav-backdrop");
  const isMobileViewport = () => window.innerWidth <= MOBILE_NAV_BREAKPOINT;

  function openMobileNav() {
    root.setAttribute("data-mobile-nav", "open");
    if (mobileNavBtn) mobileNavBtn.setAttribute("aria-expanded", "true");
    if (mobileNavBackdrop) mobileNavBackdrop.hidden = false;
  }
  function closeMobileNav() {
    root.removeAttribute("data-mobile-nav");
    if (mobileNavBtn) mobileNavBtn.setAttribute("aria-expanded", "false");
    if (mobileNavBackdrop) mobileNavBackdrop.hidden = true;
  }

  if (mobileNavBtn) {
    mobileNavBtn.addEventListener("click", () => {
      if (root.getAttribute("data-mobile-nav") === "open") closeMobileNav();
      else openMobileNav();
    });
  }
  if (mobileNavBackdrop) {
    mobileNavBackdrop.addEventListener("click", closeMobileNav);
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMobileNav();
  });
  // Tapping any nav link in the drawer should close it behind you.
  document.querySelectorAll(".navpill[data-view]").forEach((tab) => {
    tab.addEventListener("click", () => { if (isMobileViewport()) closeMobileNav(); });
  });
  // Resizing past the breakpoint (e.g. rotating to a tablet landscape)
  // shouldn't leave the drawer stuck open with no backdrop logic to close it.
  window.addEventListener("resize", () => { if (!isMobileViewport()) closeMobileNav(); });

  // --------------------------------------------------------------
  // Header status: a real check against the server, not decoration.
  // --------------------------------------------------------------
  let serverReady = false;
  let healthRetry = null;

  async function checkServerReady() {
    try {
      const r = await fetch("/api/health", { signal: AbortSignal.timeout(9000) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      serverReady = true;
      if (healthRetry) { clearTimeout(healthRetry); healthRetry = null; }
      statusEl.dataset.state = "online";
      statusText.textContent = "Online";
      updateScanBtnState();
    } catch {
      serverReady = false;
      statusEl.dataset.state = "offline";
      statusText.textContent = "Waking…";
      updateScanBtnState();
      if (!healthRetry) healthRetry = setTimeout(checkServerReady, 5000);
    }
  }
  checkServerReady();

  // --------------------------------------------------------------
  // Symbol input + timeframe chips together decide whether the scan button
  // is enabled — both are required by FXSynapse's API.
  // --------------------------------------------------------------
  function updateScanBtnState() {
    if (!serverReady) {
      scanBtn.disabled = true;
      return;
    }
    if (scanMode === "image") {
      scanBtn.disabled = !(chartFile && timeframeSelect.value);
      return;
    }
    scanBtn.disabled = !(symbolInput.value.trim() && timeframeSelect.value);
  }

  symbolInput.addEventListener("input", () => {
    clearFormError();
    updateScanBtnState();
    syncQuickpickActive();
  });

  // Quick-pick pills just fill the symbol field — same field, same scan
  // button, nothing special happens server-side.
  const quickpickEl = document.getElementById("quickpick-pairs");
  function syncQuickpickActive() {
    if (!quickpickEl) return;
    const current = symbolInput.value.trim().toUpperCase();
    quickpickEl.querySelectorAll(".quickpick__pill").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.symbol === current);
    });
  }
  if (quickpickEl) {
    quickpickEl.addEventListener("click", (e) => {
      const btn = e.target.closest(".quickpick__pill");
      if (!btn) return;
      symbolInput.value = btn.dataset.symbol;
      clearFormError();
      updateScanBtnState();
      syncQuickpickActive();
      symbolInput.focus();
    });
  }

  function clearForm() {
    symbolInput.value = "";
    clearTimeframe();
    updateScanBtnState();
  }

  // --------------------------------------------------------------
  // Scan mode: upload a chart screenshot, or name a pair. The timeframe
  // stays shared because both paths need one. Pair is the default; upload
  // is one tap away. The hero copy follows the selected tab.
  // --------------------------------------------------------------
  function swapModeCopy(el, text) {
    if (!el || el.textContent === text) return;
    el.textContent = text;
    el.classList.remove("mode-swap");
    void el.offsetWidth;
    el.classList.add("mode-swap");
  }

  function setScanMode(mode) {
    scanMode = mode === "pair" ? "pair" : "image";
    scanModeBtns.forEach((btn) => {
      const on = btn.dataset.scanMode === scanMode;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
    if (scanPairPanel) scanPairPanel.hidden = scanMode !== "pair";
    if (scanImagePanel) scanImagePanel.hidden = scanMode !== "image";
    if (scanFallbackNote) scanFallbackNote.hidden = true;

    const modeTitle = document.getElementById("scan-mode-title");
    const modeLede = document.getElementById("scan-mode-lede");
    const modeEyebrow = document.getElementById("scan-mode-eyebrow");
    if (scanMode === "image") {
      swapModeCopy(modeEyebrow, "Chart photo read");
      swapModeCopy(modeTitle, "Upload a chart. Get a plan.");
      swapModeCopy(modeLede, "Upload a chart, pick the timeframe, then scan.");
    } else {
      swapModeCopy(modeEyebrow, "Live market read");
      swapModeCopy(modeTitle, "Scan a pair. Get a plan.");
      swapModeCopy(modeLede, "Pick a pair and timeframe, then scan. Upload is optional.");
    }

    if (imageModeNote) {
      if (scanMode === "image" && !imageScanEnabled) {
        imageModeNote.textContent = "Chart-photo reading isn't switched on for this server yet. Add a vision key on the server to enable it.";
        imageModeNote.hidden = false;
      } else {
        imageModeNote.hidden = true;
      }
    }

    clearFormError();
    updateScanBtnState();
  }

  scanModeBtns.forEach((btn) => {
    btn.addEventListener("click", () => setScanMode(btn.dataset.scanMode));
  });

  function setChartFile(file) {
    if (!file) {
      chartFile = null;
      if (chartPreviewUrl) { URL.revokeObjectURL(chartPreviewUrl); chartPreviewUrl = null; }
      if (chartInput) chartInput.value = "";
      if (chartPreviewWrap) chartPreviewWrap.hidden = true;
      if (chartEmpty) chartEmpty.hidden = false;
      if (chartRemove) chartRemove.hidden = true;
      updateScanBtnState();
      return;
    }
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      showFormError("Please choose a PNG, JPG or WEBP screenshot.");
      return;
    }
    if (file.size > 7 * 1024 * 1024) {
      showFormError("That image is over 7 MB. Please choose a smaller screenshot.");
      return;
    }

    chartFile = file;
    if (chartPreviewUrl) URL.revokeObjectURL(chartPreviewUrl);
    chartPreviewUrl = URL.createObjectURL(file);
    if (chartPreview) chartPreview.src = chartPreviewUrl;
    if (chartPreviewWrap) chartPreviewWrap.hidden = false;
    if (chartEmpty) chartEmpty.hidden = true;
    if (chartRemove) chartRemove.hidden = false;
    clearFormError();
    updateScanBtnState();
  }

  if (chartInput) {
    chartInput.addEventListener("change", () => {
      setChartFile(chartInput.files && chartInput.files[0]);
    });
  }

  if (chartRemove) {
    chartRemove.addEventListener("click", (e) => {
      // The remove control lives inside the <label for="chart-file">, so
      // without this a click would open the file picker again.
      e.preventDefault();
      e.stopPropagation();
      setChartFile(null);
    });
  }

  if (chartDropzone) {
    ["dragenter", "dragover"].forEach((name) => {
      chartDropzone.addEventListener(name, (e) => {
        e.preventDefault();
        chartDropzone.classList.add("is-dragover");
      });
    });
    ["dragleave", "dragend"].forEach((name) => {
      chartDropzone.addEventListener(name, () => chartDropzone.classList.remove("is-dragover"));
    });
    chartDropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      chartDropzone.classList.remove("is-dragover");
      const dropped = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (dropped) setChartFile(dropped);
    });
  }

  setScanMode("image");
  window.addEventListener("pageshow", () => setScanMode("image"));

  // ---- Watchlist: a quick-glance strip of saved pairs, stored per-browser
  // in localStorage (no backend table needed for a convenience list like
  // this). The star on a scan result adds/removes that pair; tapping a
  // watchlist tile drops it straight into the symbol field, same as a
  // quick-pick pill.
  const WATCHLIST_KEY = "vertex_watchlist_v1";

  function loadWatchlist() {
    try {
      const raw = localStorage.getItem(WATCHLIST_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function saveWatchlist(list) {
    try {
      localStorage.setItem(WATCHLIST_KEY, JSON.stringify(list.slice(0, 12)));
    } catch {
      // Private browsing / storage disabled — the star just won't persist.
    }
  }

  function isWatchlisted(symbol) {
    if (!symbol) return false;
    return loadWatchlist().includes(symbol.toUpperCase());
  }

  function toggleWatchlist(symbol) {
    if (!symbol) return;
    const sym = symbol.toUpperCase();
    const list = loadWatchlist();
    const idx = list.indexOf(sym);
    if (idx === -1) {
      list.unshift(sym);
    } else {
      list.splice(idx, 1);
    }
    saveWatchlist(list);
    renderWatchlistStrip();
    return idx === -1; // true if it was just added
  }

  const watchlistStripEl = document.getElementById("watchlist-strip");
  const watchlistTilesEl = document.getElementById("watchlist-tiles");

  function renderWatchlistStrip() {
    if (!watchlistStripEl || !watchlistTilesEl) return;
    const list = loadWatchlist();
    if (list.length === 0) {
      watchlistStripEl.hidden = true;
      return;
    }
    watchlistStripEl.hidden = false;
    watchlistTilesEl.innerHTML = "";
    list.forEach((sym) => {
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "watchlist__tile";
      tile.dataset.symbol = sym;

      const label = document.createElement("span");
      label.textContent = sym;
      tile.appendChild(label);

      const remove = document.createElement("span");
      remove.className = "watchlist__tile-remove";
      remove.setAttribute("role", "button");
      remove.setAttribute("aria-label", `Remove ${sym} from watchlist`);
      remove.innerHTML = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      remove.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleWatchlist(sym);
        if (symbolInput.value.trim().toUpperCase() === sym) syncWatchlistStar();
      });
      tile.appendChild(remove);

      tile.addEventListener("click", () => {
        symbolInput.value = sym;
        clearFormError();
        updateScanBtnState();
        syncQuickpickActive();
        syncWatchlistStar();
        symbolInput.focus();
        symbolInput.scrollIntoView({ behavior: "smooth", block: "center" });
      });

      watchlistTilesEl.appendChild(tile);
    });
  }

  function syncWatchlistStar() {
    const btn = document.getElementById("res-watchlist-btn");
    if (!btn) return;
    const sym = (lastResultForCopy?.a?.pair_guess || "").toUpperCase();
    if (!sym) {
      btn.hidden = true;
      return;
    }
    btn.hidden = false;
    btn.classList.toggle("is-saved", isWatchlisted(sym));
    btn.setAttribute("aria-label", isWatchlisted(sym) ? "Remove from watchlist" : "Add to watchlist");
  }

  const watchlistBtn = document.getElementById("res-watchlist-btn");
  if (watchlistBtn) {
    watchlistBtn.addEventListener("click", () => {
      const sym = (lastResultForCopy?.a?.pair_guess || "").toUpperCase();
      if (!sym) return;
      toggleWatchlist(sym);
      syncWatchlistStar();
    });
  }

  renderWatchlistStrip();

  // The WhatsApp button can be dragged wherever it's out of the way, and it
  // remembers the spot per device. A tap still opens WhatsApp; only a real
  // drag (>4px) counts as moving it, so the button doesn't get stuck.
  (function makeMessageButtonDraggable() {
    const fab = document.getElementById("dm-fab");
    if (!fab) return;
    const KEY = "vertex_fab_pos_v1";
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || "null");
      if (saved && typeof saved.x === "number" && typeof saved.y === "number") {
        fab.style.left = saved.x + "px";
        fab.style.top = saved.y + "px";
        fab.style.right = "auto";
        fab.style.bottom = "auto";
      }
    } catch {}

    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let originX = 0;
    let originY = 0;

    fab.addEventListener("pointerdown", (e) => {
      const r = fab.getBoundingClientRect();
      dragging = true;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
      originX = r.left;
      originY = r.top;
      try { fab.setPointerCapture(e.pointerId); } catch {}
    });

    fab.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
      moved = true;
      const w = fab.offsetWidth;
      const h = fab.offsetHeight;
      const x = Math.min(Math.max(4, originX + dx), window.innerWidth - w - 4);
      const y = Math.min(Math.max(4, originY + dy), window.innerHeight - h - 4);
      fab.style.left = x + "px";
      fab.style.top = y + "px";
      fab.style.right = "auto";
      fab.style.bottom = "auto";
    });

    const finish = (e) => {
      if (!dragging) return;
      dragging = false;
      if (!moved) return;
      const r = fab.getBoundingClientRect();
      try { localStorage.setItem(KEY, JSON.stringify({ x: r.left, y: r.top })); } catch {}
      if (e) e.preventDefault();
    };
    fab.addEventListener("pointerup", finish);
    fab.addEventListener("pointercancel", finish);

    fab.addEventListener("click", (e) => {
      if (moved) {
        e.preventDefault();
        moved = false;
      }
    });
  })();

  // Deliberately not a new backend — it calls the same /api/analyze the Scan
  // button calls, so credits, refunds, rate limits and history behave exactly
  // as they do for a single scan. Capped at five, and it stops the moment the
  // account runs out of scans, so nobody burns a balance by accident.
  const watchlistScanAllBtn = document.getElementById("watchlist-scan-all");
  const watchlistResultsEl = document.getElementById("watchlist-results");
  const WATCHLIST_SCAN_MAX = 5;
  let watchlistScanning = false;

  function watchlistRow(sym) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "watchlist-row";
    row.dataset.state = "pending";
    row.dataset.symbol = sym;

    const left = document.createElement("span");
    left.className = "watchlist-row__sym";
    left.textContent = sym;
    row.appendChild(left);

    const right = document.createElement("span");
    right.className = "watchlist-row__meta";
    right.textContent = "queued";
    row.appendChild(right);
    return row;
  }

  function setRowState(row, state, text) {
    row.dataset.state = state;
    const meta = row.querySelector(".watchlist-row__meta");
    if (meta) meta.textContent = text;
  }

  async function scanWatchlist() {
    if (watchlistScanning) return;
    const all = loadWatchlist();
    const list = all.slice(0, WATCHLIST_SCAN_MAX);
    if (!list.length) return;

    const countText = list.length === 1 ? "1 pair" : `${list.length} pairs`;
    if (
      list.length > 1 &&
      !window.confirm(
        `Scan ${countText}? That uses one scan per pair (your free scans or credits), and it stops if you run out.`
      )
    ) {
      return;
    }

    watchlistScanning = true;
    watchlistScanAllBtn.disabled = true;
    watchlistResultsEl.hidden = false;
    watchlistResultsEl.innerHTML = "";
    if (all.length > WATCHLIST_SCAN_MAX) {
      const hint = document.createElement("p");
      hint.className = "watchlist-row__hint";
      hint.textContent = `First ${WATCHLIST_SCAN_MAX} of ${all.length} pairs.`;
      watchlistResultsEl.appendChild(hint);
    }

    const rows = new Map();
    list.forEach((sym) => {
      const row = watchlistRow(sym);
      watchlistResultsEl.appendChild(row);
      rows.set(sym, row);
    });

    const timeframe = timeframeSelect.value;
    const session = await Auth.getSession();
    const headers = { "Content-Type": "application/json" };
    if (session) headers.Authorization = `Bearer ${session.access_token}`;

    let outcomes = 0;
    try {
      for (let i = 0; i < list.length; i += 1) {
        const sym = list[i];
        const row = rows.get(sym);
        setRowState(row, "pending", `${i + 1} of ${list.length}…`);

        let data = null;
        try {
          const res = await fetch("/api/analyze", {
            method: "POST",
            headers,
            body: JSON.stringify({ symbol: sym, timeframe, requestId: getScanRequestId("pair", sym, timeframe) })
          });
          if (res.status === 401) {
            await Auth.clearSession();
            location.replace("/login?next=/app");
            return;
          }
          data = await res.json().catch(() => null);
          if (!res.ok) {
            const code = data?.code || null;
            if (code === "no_credits") {
              setRowState(row, "failed", "no scans left");
              break;
            }
            throw new Error(data?.error || `Scan failed (${res.status})`);
          }
        } catch (err) {
          setRowState(row, "failed", "failed");
          continue;
        }

        const analysis = data.analysis || {};
        clearScanRequestId("pair", sym, timeframe);
        const bias = analysis.market_bias || "—";
        const conf = Number.isFinite(Number(analysis.confidence)) ? `${Math.round(Number(analysis.confidence))}%` : "";

        row.dataset.state = "done";
        const meta = row.querySelector(".watchlist-row__meta");
        if (meta) {
          meta.innerHTML = "";
          const biasEl = document.createElement("span");
          biasEl.className = "watchlist-row__bias";
          biasEl.dataset.bias = bias;
          biasEl.textContent = bias;
          meta.appendChild(biasEl);
          const confEl = document.createElement("span");
          confEl.textContent = conf;
          meta.appendChild(confEl);
          const arrow = document.createElement("span");
          arrow.textContent = "›";
          meta.appendChild(arrow);
        }

        row.addEventListener("click", () => {
          symbolInput.value = sym;
          syncQuickpickActive();
          syncWatchlistStar();
          renderResult(analysis, data.timeframe || timeframe);
          showState("result");
          const card = document.getElementById("result-card") || stateResult;
          if (card && card.scrollIntoView) card.scrollIntoView({ behavior: "smooth", block: "start" });
        });
        outcomes += 1;
      }
    } finally {
      if (outcomes === 0 && watchlistResultsEl.childElementCount === list.length) {
        const hint = document.createElement("p");
        hint.className = "watchlist-row__hint";
        hint.textContent = "No scans completed. The pair scanner may be busy, or you may be out of scans.";
        watchlistResultsEl.appendChild(hint);
      }
      watchlistScanning = false;
      watchlistScanAllBtn.disabled = false;
      if (typeof window.__vertexRefreshCredits === "function") window.__vertexRefreshCredits();
    }
  }

  if (watchlistScanAllBtn) {
    watchlistScanAllBtn.addEventListener("click", scanWatchlist);
  }

  function showFormError(msg) {
    formError.textContent = msg;
    formError.hidden = false;
  }

  function clearFormError() {
    formError.hidden = true;
    formError.textContent = "";
  }

  // --------------------------------------------------------------
  // Submit
  // --------------------------------------------------------------
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    // Guards against a double-submit (Enter key + a click landing in the
    // same tick, or a fast double-click before the button visually
    // disables) sending two /api/analyze requests — and so spending two
    // scans — for what the person did once.
    if (scanInFlight) return;
    clearFormError();
    if (!serverReady) {
      showFormError("Vertex is waking up. Give it a few seconds, then scan again.");
      return;
    }

    if (scanMode === "image") {
      if (!chartFile) {
        showFormError("Choose a chart screenshot first.");
        return;
      }
      if (!timeframeSelect.value) {
        showFormError("Pick a timeframe.");
        return;
      }
      await runScan("", timeframeSelect.value, chartFile);
      return;
    }

    const symbol = symbolInput.value.trim().toUpperCase();
    if (!symbol) {
      showFormError("Enter a pair or symbol first.");
      return;
    }
    if (!timeframeSelect.value) {
      showFormError("Pick a timeframe.");
      return;
    }

    if (isLikelyDuplicateScan(symbol, timeframeSelect.value)) {
      const proceed = window.confirm(
        `You scanned ${symbol} on this timeframe less than 2 minutes ago. The chart probably hasn't changed much — scan again anyway and use another credit?`
      );
      if (!proceed) return;
    }

    await runScan(symbol, timeframeSelect.value);
  });

  retryBtn.addEventListener("click", () => {
    if (scanInFlight) return;
    if (scanMode === "image" && chartFile && timeframeSelect.value) {
      runScan("", timeframeSelect.value, chartFile);
      return;
    }
    const symbol = symbolInput.value.trim().toUpperCase();
    if (symbol && timeframeSelect.value) {
      runScan(symbol, timeframeSelect.value);
    } else {
      showState("empty");
    }
  });

  if (backToScannerBtn) {
    backToScannerBtn.addEventListener("click", () => {
      // Return to the exact upload setup that produced this image scan.
      // Keep chartFile, its preview URL, the selected timeframe and scan mode.
      if (scanView) scanView.classList.remove("view-scan--result");
      if (scanFallbackNote) scanFallbackNote.hidden = true;
      showState("empty");
      window.scrollTo({ top: 0, behavior: "smooth" });
      scanBtn.focus();
    });
  }

  scanAgainBtn.addEventListener("click", () => {
    // A genuinely fresh scan starts with no old timeframe or upload.
    if (scanView) scanView.classList.remove("view-scan--result");
    if (scanFallbackNote) scanFallbackNote.hidden = true;
    setChartFile(null);
    setScanMode("image");
    clearForm();
    clearFormError();
    showState("empty");
    window.scrollTo({ top: 0, behavior: "smooth" });
    scanBtn.focus();
  });

  // "Rescan this chart": re-runs the same symbol/timeframe that was just
  // scanned (prices move fast, so a trader often wants a fresh read on the
  // exact same chart rather than starting over).
  const rescanSameBtn = document.getElementById("rescan-same-btn");
  if (rescanSameBtn) {
    rescanSameBtn.addEventListener("click", () => {
      if (scanInFlight) return;
      if (scanMode === "image" && chartFile && timeframeSelect.value) {
        runScan("", timeframeSelect.value, chartFile);
        return;
      }
      try {
        const raw = localStorage.getItem(LAST_SCAN_KEY);
        if (!raw) return;
        const { symbol, timeframe } = JSON.parse(raw);
        if (symbol && timeframe) runScan(symbol, timeframe);
      } catch {}
    });
  }

  // One-tap "copy trade plan": formats the current scan's bias, entry, stop
  // and targets as plain text ready to paste into MT4/MT5, a broker app, or
  // a chat with whoever's following your calls.
  const copyPlanBtn = document.getElementById("res-copy-plan-btn");
  if (copyPlanBtn) {
    copyPlanBtn.addEventListener("click", async () => {
      if (!lastResultForCopy) return;
      const { a, timeframe } = lastResultForCopy;
      const pair = a.pair_guess ? friendlySymbol(a.pair_guess) : "Symbol unclear";
      const tf = timeframe ? (TF_LABELS[timeframe] || timeframe) : "—";
      const bias = a.market_bias || "Neutral / Ranging";
      const firstEntry = Array.isArray(a.potential_entries) ? a.potential_entries[0] : null;
      const side = (firstEntry?.type || "").toLowerCase();
      const signal = side === "long" ? "BUY" : side === "short" ? "SELL" : "WAIT";
      const entryLine = firstEntry?.entry_zone || firstEntry?.entry || "—";
      const sl = a.stop_loss?.suggestion || "—";
      const targets = Array.isArray(a.take_profit) ? a.take_profit : [];
      const tpLine = targets.length > 0 ? targets.map((t) => t.target).join("  ·  ") : "—";

      const lines = [
        `Vertex AI — ${pair} (${tf})`,
        `${signal} — ${bias}`,
        `Entry: ${entryLine}`,
        `Stop loss: ${sl}`,
        `Take profit: ${tpLine}`,
      ];
      if (a.invalidation) lines.push(`Invalidation: ${a.invalidation}`);

      const text = lines.join("\n");
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // Clipboard API can be blocked (older browsers, non-HTTPS); fall back
        // to a hidden textarea + execCommand so the button still works.
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand("copy"); } catch {}
        document.body.removeChild(ta);
      }

      const label = copyPlanBtn.querySelector("span");
      const prevLabel = label.textContent;
      copyPlanBtn.classList.add("is-copied");
      label.textContent = "Copied!";
      setTimeout(() => {
        copyPlanBtn.classList.remove("is-copied");
        label.textContent = prevLabel;
      }, 1800);
    });
  }

  // When a scan fails for lack of credits, look at how often this user has
  // actually been scanning (from their own history) and suggest whichever
  // bundle roughly matches that pace, instead of just pointing at the
  // generic Credits tab.
  async function suggestBundleFromUsage() {
    const el = document.getElementById("bundle-suggestion");
    if (!el) return;
    try {
      const session = await Auth.getSession();
      if (!session) return;
      const res = await fetch("/api/history", { headers: { Authorization: `Bearer ${session.access_token}` } });
      if (!res.ok) return;
      const data = await res.json();
      const items = Array.isArray(data.items) ? data.items : [];
      const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
      const recentCount = items.filter((i) => new Date(i.created_at).getTime() >= cutoff).length;
      const perDay = recentCount / 14;

      // Only two packs are offered now: Taster for occasional scans and
      // Starter for regular use. Heavy users still get the largest pack.
      const bundle = perDay >= 0.5 ? "starter" : "quick";
      const label = perDay >= 0.5 ? "Starter (20 scans)" : "Taster (10 scans)";

      el.textContent = `Based on how often you've been scanning, ${label} should last you a while.`;
      el.hidden = false;
      el.dataset.bundle = bundle;
    } catch {
      // Best-effort — the generic "Buy more credits" link still works.
    }
  }

  // "Report issue": flags a specific scan as a bad/wrong read, auto-attaching
  // the scan's own details (pair, timeframe, bias, confidence) to the
  // existing feedback inbox — same /api/feedback route and admin email alert
  // as the Help tab's general feedback form, just pre-filled with context
  // the user shouldn't have to retype.
  const reportIssueBtn = document.getElementById("res-report-issue-btn");
  const reportIssueWrap = document.getElementById("res-report-issue-wrap");
  const reportIssueText = document.getElementById("res-report-issue-text");
  const reportIssueSubmit = document.getElementById("res-report-issue-submit");
  const reportIssueCancel = document.getElementById("res-report-issue-cancel");
  const reportIssueStatus = document.getElementById("res-report-issue-status");
  if (reportIssueBtn && reportIssueWrap) {
    reportIssueBtn.addEventListener("click", () => {
      reportIssueWrap.hidden = !reportIssueWrap.hidden;
      if (!reportIssueWrap.hidden) reportIssueText.focus();
    });
  }
  if (reportIssueCancel) {
    reportIssueCancel.addEventListener("click", () => {
      reportIssueWrap.hidden = true;
      reportIssueText.value = "";
      if (reportIssueStatus) reportIssueStatus.hidden = true;
    });
  }
  if (reportIssueSubmit) {
    reportIssueSubmit.addEventListener("click", async () => {
      if (!lastResultForCopy) return;
      const { a, timeframe } = lastResultForCopy;
      const pair = a.pair_guess ? friendlySymbol(a.pair_guess) : "unknown pair";
      const tf = timeframe ? (TF_LABELS[timeframe] || timeframe) : "—";
      const bias = a.market_bias || "—";
      const confidence = typeof a.confidence === "number" ? `${a.confidence}%` : "—";
      const userNote = reportIssueText.value.trim();
      const message =
        `[Bad signal report] ${pair} (${tf}) — bias: ${bias}, confidence: ${confidence}` +
        (userNote ? `\n\nUser's note: ${userNote}` : "\n\n(No additional comment from user.)");

      reportIssueSubmit.disabled = true;
      reportIssueSubmit.classList.add("is-loading");
      try {
        const session = await Auth.getSession();
        if (!session) return;
        const res = await fetch("/api/feedback", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ message })
        });
        if (res.ok) {
          if (reportIssueStatus) {
            reportIssueStatus.textContent = "Thanks — reported. We'll take a look.";
            reportIssueStatus.hidden = false;
            reportIssueStatus.classList.remove("credits-status--error");
          }
          reportIssueText.value = "";
          setTimeout(() => { reportIssueWrap.hidden = true; }, 2000);
        } else if (reportIssueStatus) {
          reportIssueStatus.textContent = "Could not send that report. Please try again.";
          reportIssueStatus.hidden = false;
          reportIssueStatus.classList.add("credits-status--error");
        }
      } catch {
        if (reportIssueStatus) {
          reportIssueStatus.textContent = "Could not send that report. Please try again.";
          reportIssueStatus.hidden = false;
          reportIssueStatus.classList.add("credits-status--error");
        }
      } finally {
        reportIssueSubmit.disabled = false;
        reportIssueSubmit.classList.remove("is-loading");
      }
    });
  }

  // "Copy as text": the full scan result (structure, levels, plan, risk
  // note) as one plain-text block — more than the plan-only copy above,
  // for pasting into notes, a journal entry, or a longer message.
  const copyTextBtn = document.getElementById("res-copy-text-btn");
  if (copyTextBtn) {
    copyTextBtn.addEventListener("click", async () => {
      if (!lastResultForCopy) return;
      const { a, timeframe } = lastResultForCopy;
      const pair = a.pair_guess ? friendlySymbol(a.pair_guess) : "Symbol unclear";
      const tf = timeframe ? (TF_LABELS[timeframe] || timeframe) : "—";
      const bias = a.market_bias || "Neutral / Ranging";
      const structure = a.market_structure || {};
      const firstEntry = Array.isArray(a.potential_entries) ? a.potential_entries[0] : null;
      const side = (firstEntry?.type || "").toLowerCase();
      const signal = side === "long" ? "BUY" : side === "short" ? "SELL" : "WAIT";
      const entryLine = firstEntry?.entry_zone || firstEntry?.entry || "—";
      const sl = a.stop_loss?.suggestion || "—";
      const targets = Array.isArray(a.take_profit) ? a.take_profit : [];
      const tpLine = targets.length > 0 ? targets.map((t) => t.target).join("  ·  ") : "—";
      const keyLevels = Array.isArray(structure.key_levels) ? structure.key_levels : [];

      const lines = [
        `Vertex AI — ${pair} (${tf})`,
        `${signal} — ${bias}`,
        "",
        "Market structure:",
        structure.trend || "Not enough data to describe trend.",
      ];
      if (structure.chart_pattern) lines.push(`Pattern: ${structure.chart_pattern}`);
      if (keyLevels.length > 0) {
        lines.push("Key levels:");
        keyLevels.forEach((lvl) => lines.push(`- ${lvl}`));
      }
      lines.push("", "Trade plan:");
      lines.push(`Entry: ${entryLine}`);
      lines.push(`Stop loss: ${sl}`);
      lines.push(`Take profit: ${tpLine}`);
      if (a.invalidation) lines.push(`Invalidation: ${a.invalidation}`);
      if (a.notes) lines.push("", `Notes: ${a.notes}`);
      if (typeof a.confidence === "number") lines.push("", `Confidence: ${a.confidence}%`);

      const text = lines.join("\n");
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand("copy"); } catch {}
        document.body.removeChild(ta);
      }

      const label = copyTextBtn.querySelector("span");
      const prevLabel = label.textContent;
      copyTextBtn.classList.add("is-copied");
      label.textContent = "Copied!";
      setTimeout(() => {
        copyTextBtn.classList.remove("is-copied");
        label.textContent = prevLabel;
      }, 1800);
    });
  }

  // --- Marked-chart viewer ------------------------------------------------
  // The scan result embeds the trader's screenshot with a label rail on the
  // right. At phone width that rail is unreadable, so the image opens in a
  // full-screen viewer that fits to the screen and zooms from there. One
  // delegated listener, because the image element survives across scans.
  (function () {
    const overlay = document.getElementById("chart-lightbox");
    const stage = document.getElementById("chart-lightbox-stage");
    const view = document.getElementById("chart-lightbox-img");
    if (!overlay || !stage || !view) return;

    const btnIn = document.getElementById("chart-lightbox-in");
    const btnOut = document.getElementById("chart-lightbox-out");
    const btnFit = document.getElementById("chart-lightbox-fit");
    const btnClose = document.getElementById("chart-lightbox-close");

    let scale = 1;
    let naturalW = 0;
    let fittedW = 0;

    function fitWidth() {
      return Math.max(160, stage.clientWidth - 28);
    }

    function render() {
      const base = Math.min(fitWidth(), naturalW || fitWidth());
      fittedW = base;
      view.style.width = Math.round(base * scale) + "px";
    }

    function setScale(next) {
      const maxScale = naturalW ? Math.max(1, (naturalW / Math.max(1, fittedW)) * 4) : 4;
      const beforeWidth = fittedW * scale;
      scale = Math.max(1, Math.min(next, maxScale));
      render();
      const afterWidth = fittedW * scale;
      if (beforeWidth > 0) {
        const anchor = (stage.scrollLeft + stage.clientWidth / 2) / beforeWidth;
        const vAnchor = (stage.scrollTop + stage.clientHeight / 2) / beforeWidth;
        stage.scrollLeft = anchor * afterWidth - stage.clientWidth / 2;
        stage.scrollTop = Math.max(0, vAnchor * afterWidth - stage.clientHeight / 2);
      }
    }

    function openViewer(src) {
      if (!src) return;
      view.src = src;
      view.removeAttribute("style");
      naturalW = 0;
      scale = 1;
      overlay.hidden = false;
      document.documentElement.classList.add("lightbox-open");
      const ready = () => {
        naturalW = view.naturalWidth || 0;
        render();
        stage.scrollLeft = Math.max(0, (stage.scrollWidth - stage.clientWidth) / 2);
        stage.scrollTop = 0;
      };
      if (view.complete && view.naturalWidth) ready();
      else view.addEventListener("load", ready, { once: true });
      if (btnClose) btnClose.focus();
    }

    function closeViewer() {
      overlay.hidden = true;
      document.documentElement.classList.remove("lightbox-open");
    }

    document.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const img = target.closest("#res-marked-img");
      if (img) {
        event.preventDefault();
        openViewer(img.getAttribute("src"));
        return;
      }
      if (target.closest("#res-marked-zoom-btn")) {
        const marked = document.getElementById("res-marked-img");
        if (marked) openViewer(marked.getAttribute("src"));
        return;
      }
      if (target.closest("#chart-lightbox-close")) { closeViewer(); return; }
      if (target.closest("#chart-lightbox-in")) { setScale(scale * 1.6); return; }
      if (target.closest("#chart-lightbox-out")) { setScale(scale / 1.6); return; }
      if (target.closest("#chart-lightbox-fit")) {
        scale = 1;
        render();
        stage.scrollLeft = 0;
        stage.scrollTop = 0;
        return;
      }
      if (target === overlay || target === stage) closeViewer();
    });

    document.addEventListener("keydown", (event) => {
      const marked = document.getElementById("res-marked-img");
      if (overlay.hidden) {
        // The image is a button for keyboard and screen-reader users, and a
        // div is not clickable by Enter on its own.
        if (marked && document.activeElement === marked && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          openViewer(marked.getAttribute("src"));
        }
        return;
      }
      if (event.key === "Escape") { closeViewer(); return; }
      if (event.key === "+" || event.key === "=") { event.preventDefault(); setScale(scale * 1.6); return; }
      if (event.key === "-") { event.preventDefault(); setScale(scale / 1.6); }
    });

    window.addEventListener("resize", () => { if (!overlay.hidden) render(); });
  })();

  // One-tap "share as image": renders the current plan as a branded card
  // (canvas, drawn client-side — no server round trip) with a QR code back
  // to Vertex, ready to post or share. Uses the Web Share API on mobile
  // (native share sheet) and falls back to a plain download on desktop.
  const shareImageBtn = document.getElementById("res-share-image-btn");
  if (shareImageBtn) {
    shareImageBtn.addEventListener("click", async () => {
      if (!lastResultForCopy) return;
      const label = shareImageBtn.querySelector("span");
      const prevLabel = label.textContent;
      label.textContent = "Building…";
      shareImageBtn.disabled = true;
      try {
        const refCode = await getMyReferralCode();
        const blob = await buildShareCard(lastResultForCopy, refCode);
        const file = new File([blob], "vertex-plan.png", { type: "image/png" });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: "Vertex trade plan" });
        } else {
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = "vertex-plan.png";
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 2000);
        }
      } catch (err) {
        if (err.name !== "AbortError") console.error("Share card failed:", err);
      } finally {
        label.textContent = prevLabel;
        shareImageBtn.disabled = false;
      }
    });
  }

  // One-tap "log this trade": pre-fills the Journal form from the scan that
  // just ran (pair + direction from the first entry's bias) and jumps to
  // the Journal tab, instead of making someone retype it from memory.
  const logJournalBtn = document.getElementById("res-log-journal-btn");
  if (logJournalBtn) {
    logJournalBtn.addEventListener("click", () => {
      if (!lastResultForCopy) return;
      const { a } = lastResultForCopy;
      const firstEntry = Array.isArray(a.potential_entries) ? a.potential_entries[0] : null;
      const side = (firstEntry?.type || "").toLowerCase();
      const direction = side === "short" ? "sell" : "buy";
      const pairInput = document.getElementById("journal-pair");
      const directionSelect = document.getElementById("journal-direction");
      const entryInput = document.getElementById("journal-entry");
      if (pairInput) pairInput.value = a.pair_guess || "";
      if (directionSelect) directionSelect.value = direction;
      if (entryInput && firstEntry && typeof firstEntry.entry_raw === "number") entryInput.value = firstEntry.entry_raw;
      location.hash = "#journal";
      setTimeout(() => pairInput && pairInput.focus(), 150);
    });
  }

  function buildShareCard({ a, timeframe }, referralCode) {
    return new Promise((resolve, reject) => {
      try {
        const W = 1080, H = 1350;
        const canvas = document.createElement("canvas");
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext("2d");

        const pair = a.pair_guess ? friendlySymbol(a.pair_guess) : "Vertex scan";
        const tf = timeframe ? (TF_LABELS[timeframe] || timeframe) : "—";
        const firstEntry = Array.isArray(a.potential_entries) ? a.potential_entries[0] : null;
        const side = (firstEntry?.type || "").toLowerCase();
        const isLong = side === "long";
        const signal = side === "long" ? "BUY" : side === "short" ? "SELL" : "WAIT";
        const bullColor = "#2BE0A6";
        const bearColor = "#FF5F7E";
        const signalColor = side === "long" ? bullColor : side === "short" ? bearColor : "#C0AB96";
        const entryLine = firstEntry?.entry_zone || firstEntry?.entry || "—";
        const sl = a.stop_loss?.suggestion || "—";
        const targets = Array.isArray(a.take_profit) ? a.take_profit : [];
        const tpLine = targets.length > 0 ? targets.map((t) => t.target).join("  ·  ") : "—";
        const confidence = typeof a.confidence === "number" ? a.confidence : null;

        // Background — warm charcoal with a molten glow behind the mark.
        const grad = ctx.createLinearGradient(0, 0, 0, H);
        grad.addColorStop(0, "#17110C");
        grad.addColorStop(0.55, "#0E0A07");
        grad.addColorStop(1, "#050302");
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, W, H);

        const glow = ctx.createRadialGradient(W / 2, 110, 0, W / 2, 110, 760);
        glow.addColorStop(0, "rgba(232,162,74,0.16)");
        glow.addColorStop(1, "rgba(232,162,74,0)");
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, W, H);

        // Brand — same mark as the site header, drawn on the canvas.
        ctx.strokeStyle = "#E8A24A";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(90, 86, 22, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = "#FFD08A";
        ctx.lineWidth = 3;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(80, 92);
        ctx.lineTo(89, 81);
        ctx.lineTo(96, 88);
        ctx.lineTo(103, 78);
        ctx.stroke();

        ctx.fillStyle = "#F7EFE5";
        ctx.font = "800 40px 'Inter Tight', sans-serif";
        ctx.fillText("VERTEX", 124, 96);
        ctx.fillStyle = "#B08A5A";
        ctx.font = "600 19px 'Inter', sans-serif";
        ctx.fillText("CHART SCANNER", 124, 122);

        // Pair + timeframe
        ctx.fillStyle = "#F7EFE5";
        ctx.font = "800 64px 'Inter Tight', sans-serif";
        ctx.fillText(pair, 64, 230);
        ctx.fillStyle = "#C0AB96";
        ctx.font = "600 28px 'Inter', sans-serif";
        ctx.fillText(tf, 64, 270);

        // Signal badge
        ctx.fillStyle = signalColor;
        ctx.font = "900 120px 'Inter Tight', sans-serif";
        ctx.fillText(signal, 64, 420);

        // Stat boxes — the part people actually screenshot. Gold frames on warm
        // panels, values in mono so a price reads like a terminal, not a poster.
        const statsY = 500;
        const boxX = 64;
        const boxW = W - 128;
        const boxH = 102;
        const gap = 16;
        const stats = [
          ["ENTRY", entryLine],
          ["STOP LOSS", sl],
          ["TAKE PROFIT", tpLine]
        ];

        const roundRect = (x, y, w, h, r) => {
          ctx.beginPath();
          if (typeof ctx.roundRect === "function") {
            ctx.roundRect(x, y, w, h, r);
          } else {
            ctx.moveTo(x + r, y);
            ctx.arcTo(x + w, y, x + w, y + h, r);
            ctx.arcTo(x + w, y + h, x, y + h, r);
            ctx.arcTo(x, y + h, x, y, r);
            ctx.arcTo(x, y, x + w, y, r);
            ctx.closePath();
          }
        };

        stats.forEach(([lbl, val], i) => {
          const boxY = statsY + i * (boxH + gap);
          roundRect(boxX, boxY, boxW, boxH, 14);
          ctx.fillStyle = "rgba(232,162,74,0.055)";
          ctx.fill();
          ctx.strokeStyle = "rgba(232,162,74,0.30)";
          ctx.lineWidth = 1.5;
          ctx.stroke();

          ctx.fillStyle = "#B08A5A";
          ctx.font = "700 20px 'Inter', sans-serif";
          ctx.fillText(lbl, boxX + 28, boxY + 32);

          const s = String(val);
          ctx.fillStyle = "#F7EFE5";
          ctx.font = `${s.length > 22 ? "700 28px" : "700 38px"} 'IBM Plex Mono', monospace`;
          ctx.fillText(s, boxX + 28, boxY + 76);
        });

        if (confidence !== null) {
          const confY = statsY + 3 * (boxH + gap) + 4;
          roundRect(boxX, confY, boxW, 88, 14);
          ctx.fillStyle = "rgba(232,162,74,0.045)";
          ctx.fill();
          ctx.strokeStyle = "rgba(232,162,74,0.24)";
          ctx.lineWidth = 1.5;
          ctx.stroke();

          ctx.fillStyle = "#B08A5A";
          ctx.font = "700 20px 'Inter', sans-serif";
          ctx.fillText("CONFIDENCE", boxX + 28, confY + 30);

          ctx.fillStyle = "#F7EFE5";
          ctx.font = "700 30px 'IBM Plex Mono', monospace";
          ctx.fillText(confidence + "%", boxX + 28, confY + 66);

          const barX = boxX + 200;
          const barW = boxW - 228;
          const barY = confY + 46;
          roundRect(barX, barY, barW, 8, 4);
          ctx.fillStyle = "rgba(232,162,74,0.16)";
          ctx.fill();
          roundRect(barX, barY, (barW * Math.max(0, Math.min(100, confidence))) / 100, 8, 4);
          ctx.fillStyle = "#E8A24A";
          ctx.fill();
        }

        // Footer + QR
        ctx.strokeStyle = "rgba(232,162,74,0.22)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(64, H - 180);
        ctx.lineTo(W - 64, H - 180);
        ctx.stroke();

        ctx.fillStyle = "#E8A24A";
        ctx.font = "600 24px 'Inter', sans-serif";
        ctx.fillText("Scanned with Vertex", 64, H - 130);
        ctx.fillStyle = "#806E5E";
        ctx.font = "500 20px 'Inter', sans-serif";
        ctx.fillText("Not financial advice.", 64, H - 95);

        try {
          const qr = qrcode(4, "M");
          // Follow the host the app is actually served from, so a scan of this
          // card keeps working when the custom domain replaces onrender.com.
          const shareOrigin =
            typeof location !== "undefined" && /^https?:$/.test(location.protocol)
              ? location.origin
              : "https://vertex-9s4c.onrender.com";
          const qrUrl = referralCode
            ? `${shareOrigin}/signup?ref=${encodeURIComponent(referralCode)}`
            : `${shareOrigin}/signup?ref=share`;
          qr.addData(qrUrl);
          qr.make();
          const qrSize = 140;
          const modules = qr.getModuleCount();
          const cell = qrSize / modules;
          const qrX = W - 64 - qrSize;
          const qrY = H - 180 + 20;
          ctx.fillStyle = "#fff";
          ctx.fillRect(qrX - 10, qrY - 10, qrSize + 20, qrSize + 20);
          ctx.fillStyle = "#060403";
          for (let row = 0; row < modules; row++) {
            for (let col = 0; col < modules; col++) {
              if (qr.isDark(row, col)) {
                ctx.fillRect(qrX + col * cell, qrY + row * cell, cell, cell);
              }
            }
          }
        } catch (qrErr) {
          console.error("QR render skipped:", qrErr.message);
        }

        canvas.toBlob((blob) => {
          if (blob) resolve(blob); else reject(new Error("Could not render image."));
        }, "image/png");
      } catch (err) {
        reject(err);
      }
    });
  }

  // Steps the loading checklist walks through while a scan is running. There
  // is no real progress signal from the server (a single API call, not a
  // stream), so this is a paced simulation that holds on the last step
  // until the caller marks it done the moment a real response lands —
  // same idea as the old percentage bar, just expressed as checked-off
  // work instead of a number climbing.
  const HUD_STEP_DURATIONS_MS = [1400, 1700, 1500, 2200]; // last one just holds, see below
  let hudTimer = null;

  // Decorative candlestick strip + price line drawn behind the HUD. Purely
  // cosmetic (randomized each run), but an empty <g>/<path> here used to
  // leave the whole background blank except for the gradient glow, so the
  // "scanning" screen looked unfinished. Regenerated every time a scan
  // starts so it never repeats identically.
  function buildHudBackground() {
    const group = document.getElementById("scan-hud-candles");
    const priceLine = document.getElementById("scan-hud-priceline");
    if (!group || !priceLine) return;

    const COUNT = 28;
    const startX = 60;
    const endX = 940;
    const step = (endX - startX) / (COUNT - 1);
    const baseY = 740;
    const topY = 280;

    let prevClose = baseY;
    let markup = "";
    const points = [];

    for (let i = 0; i < COUNT; i++) {
      const t = i / (COUNT - 1);
      const trendTarget = baseY - (baseY - topY) * t;
      const noise = (Math.random() - 0.5) * 46;
      const close = trendTarget + noise;
      const open = prevClose;
      prevClose = close;

      const bodyTop = Math.min(open, close);
      const bodyHeight = Math.max(Math.abs(close - open), 7);
      const wickHigh = bodyTop - (Math.random() * 20 + 6);
      const wickLow = bodyTop + bodyHeight + (Math.random() * 20 + 6);
      const isUp = close <= open; // smaller y = higher price on screen
      const x = startX + step * i;
      const fill = isUp ? "url(#hud-green)" : "#4B5B53";
      const wickColor = isUp ? "#2DAE78" : "#45544C";

      markup += `<line x1="${x.toFixed(1)}" y1="${wickHigh.toFixed(1)}" x2="${x.toFixed(1)}" y2="${wickLow.toFixed(1)}" stroke="${wickColor}" stroke-width="2"/>`;
      markup += `<rect x="${(x - 7.5).toFixed(1)}" y="${bodyTop.toFixed(1)}" width="15" height="${bodyHeight.toFixed(1)}" rx="2.5" fill="${fill}" opacity="0.92"/>`;
      points.push(`${x.toFixed(1)},${close.toFixed(1)}`);
    }

    group.innerHTML = markup;
    priceLine.setAttribute("d", `M ${points[0]} L ${points.slice(1).join(" L ")}`);
  }

  function setHudStep(index, { done = false } = {}) {
    scanHudCheckItems.forEach((item, i) => {
      item.classList.remove("is-active", "is-done");
      if (i < index || (i === index && done)) item.classList.add("is-done");
      else if (i === index) item.classList.add("is-active");
    });
  }

  function startScanHud() {
    buildHudBackground();
    let step = 0;
    setHudStep(step);
    const advance = () => {
      if (step >= scanHudCheckItems.length - 1) return; // hold on the last step
      step += 1;
      setHudStep(step);
      hudTimer = setTimeout(advance, HUD_STEP_DURATIONS_MS[step] || 1800);
    };
    hudTimer = setTimeout(advance, HUD_STEP_DURATIONS_MS[0]);
  }

  function finishScanHud(success) {
    if (hudTimer) {
      clearTimeout(hudTimer);
      hudTimer = null;
    }
    if (success) {
      setHudStep(scanHudCheckItems.length - 1, { done: true });
    }
  }

  // The image path is a background job now. The first request only wakes the
  // server, prepares the image and returns a job id; the AI runs after.
  // Render's free instance can take ~50s to wake, so allow 90s for the start
  // and 180s for the poll. Pair scans stay fast.
  const PAIR_SCAN_TIMEOUT_MS = 60000;
  const IMAGE_SCAN_START_TIMEOUT_MS = 90000;
  const IMAGE_SCAN_POLL_DEADLINE_MS = 180000;

  const LAST_SCAN_KEY = "vertex_last_scan";
  function saveLastScan(symbol, timeframe) {
    try { localStorage.setItem(LAST_SCAN_KEY, JSON.stringify({ symbol, timeframe, at: Date.now() })); } catch {}
  }
  // Same symbol+timeframe scanned in the last 2 minutes almost certainly
  // means the chart hasn't moved enough to be worth a second credit — warn
  // once rather than silently letting it through (the user can still say yes).
  const DUPLICATE_SCAN_WINDOW_MS = 2 * 60 * 1000;
  function isLikelyDuplicateScan(symbol, timeframe) {
    try {
      const raw = localStorage.getItem(LAST_SCAN_KEY);
      if (!raw) return false;
      const last = JSON.parse(raw);
      if (!last.at || last.symbol !== symbol || last.timeframe !== timeframe) return false;
      return Date.now() - last.at < DUPLICATE_SCAN_WINDOW_MS;
    } catch {
      return false;
    }
  }
  function restoreLastScan() {
    try {
      const raw = localStorage.getItem(LAST_SCAN_KEY);
      if (!raw) return;
      const { symbol, timeframe } = JSON.parse(raw);
      if (symbol) {
        symbolInput.value = symbol;
        syncQuickpickActive();
      }
      if (timeframe) {
        const radio = document.querySelector(`input[name="tf"][value="${timeframe}"]`);
        if (radio) {
          radio.checked = true;
          timeframeSelect.value = timeframe;
        } else {
          // The simplified picker may not show this old timeframe. Fall back
          // to H4 instead of leaving the scan button disabled with no choice.
          const h4 = document.querySelector('input[name="tf"][value="H4"]');
          if (h4) {
            h4.checked = true;
            timeframeSelect.value = "H4";
          }
        }
      }
      updateScanBtnState();
    } catch {}
  }
  restoreLastScan();

  // First run: nobody should land on an empty box and have to decide what to
  // type. Prefill the read that looks best on a phone (Gold, 4H) and say so.
  // It disappears the moment they scan once, because restoreLastScan() then
  // fills their own last pair instead.
  (function firstRunNudge() {
    let hasLast = false;
    try { hasLast = Boolean(localStorage.getItem("vertex_last_scan")); } catch {}
    if (hasLast) return;
    if (!symbolInput.value.trim()) symbolInput.value = "XAUUSD";
    const h4 = document.querySelector('input[name="tf"][value="H4"]');
    if (h4 && !document.querySelector('input[name="tf"]:checked')) {
      h4.checked = true;
      if (timeframeSelect) timeframeSelect.value = "H4";
    }
    syncQuickpickActive();
    updateScanBtnState();
  })();

  async function runScan(symbol, timeframe, imageFile = null) {
    const requestId = imageFile
      ? getScanRequestId("image", null, timeframe, imageFile)
      : getScanRequestId("pair", symbol, timeframe);
    if (!imageFile) saveLastScan(symbol, timeframe);
    if (!imageFile && scanView) scanView.classList.remove("view-scan--result");
    scanInFlight = true;
    if (imageFallbackBtn) imageFallbackBtn.hidden = true;
    if (scanFallbackNote) scanFallbackNote.hidden = true;
    setLoadingUI(true);
    if (scanHudBg) scanHudBg.hidden = true;
    showState("loading");
    startScanHud();

    async function pollImageScan(scanId, authHeaders) {
      const deadline = Date.now() + IMAGE_SCAN_POLL_DEADLINE_MS;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 2000));

        let pollRes;
        try {
          pollRes = await fetch(`/api/analyze-image/${encodeURIComponent(scanId)}`, {
            headers: authHeaders,
            signal: AbortSignal.timeout(15000)
          });
        } catch (err) {
          if (err.name === "AbortError") continue;
          throw err;
        }

        if (pollRes.status === 401) {
          finishScanHud(false);
          await Auth.clearSession();
          location.replace("/login?next=/app");
          throw new Error("Session expired. Please log in again.");
        }

        const raw = await pollRes.text();
        let data;
        try {
          data = JSON.parse(raw);
        } catch {
          throw new Error(`Server error (${pollRes.status}). Please try again.`);
        }

        if (!pollRes.ok) {
          const err = new Error(data.error || "Could not read the scan status.");
          err.code = data.code || null;
          throw err;
        }

        if (data.status === "done" && data.analysis) return data;
        if (data.status === "failed") {
          throw new Error(data.error || "The image reader failed. Please try again.");
        }
      }

      throw new Error("The image scan is taking too long. Please try again.");
    }

    const controller = new AbortController();
    const scanTimeoutMs = imageFile ? IMAGE_SCAN_START_TIMEOUT_MS : PAIR_SCAN_TIMEOUT_MS;
    const timeoutId = setTimeout(() => controller.abort(), scanTimeoutMs);

    try {
      // Ask for the session at scan time rather than caching it: supabase-js
      // refreshes the access token when it is close to expiring.
      const session = await Auth.getSession();
      const headers = {};
      if (session) headers.Authorization = `Bearer ${session.access_token}`;

      let res;
      if (imageFile) {
        const body = new FormData();
        body.append("chart", imageFile);
        body.append("timeframe", timeframe);
        body.append("requestId", requestId);
        res = await fetch("/api/analyze-image", {
          method: "POST",
          headers,
          body,
          signal: controller.signal
        });
      } else {
        headers["Content-Type"] = "application/json";
        res = await fetch("/api/analyze", {
          method: "POST",
          headers,
          body: JSON.stringify({ symbol, timeframe, requestId }),
          signal: controller.signal
        });
      }

      if (res.status === 401) {
        // The server did not accept the token. Drop it here too, otherwise the
        // log in page would see a stored session and send the user straight back.
        finishScanHud(false);
        await Auth.clearSession();
        location.replace("/login?next=/app");
        return;
      }

      // The server always replies with JSON, but a slow host (waking up from
      // idle, or timing out at the network layer) can hand back a plain-text
      // or HTML error page instead. Read the body as text first so that case
      // produces a readable message instead of a silent parse crash.
      const raw = await res.text();
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        throw new Error(
          res.ok
            ? "The server sent back something unexpected. Please try again."
            : `Server error (${res.status}). If the site was just idle, it may still be waking up — please try again in a moment.`
        );
      }

      if (!res.ok) {
        const err = new Error(data.error || "Something went wrong while analyzing the chart.");
        err.code = data.code || null;
        throw err;
      }

      if (imageFile && data.status === "pending" && data.scanId) {
        data = await pollImageScan(data.scanId, headers);
      }

      finishScanHud(true);
      if (imageFallbackBtn) imageFallbackBtn.hidden = true;
      historyLoaded = false; // the server just saved this scan; refetch next time History is opened
      renderResult(data.analysis, data.timeframe);
      clearScanRequestId(imageFile ? "image" : "pair", symbol, timeframe, imageFile);
      if (scanView) {
        if (imageFile) scanView.classList.add("view-scan--result");
        else scanView.classList.remove("view-scan--result");
      }
      showState("result");
      if (typeof window.__vertexRefreshCredits === "function") window.__vertexRefreshCredits();
    } catch (err) {
      finishScanHud(false);
      const bundleSuggestionEl = document.getElementById("bundle-suggestion");
      if (bundleSuggestionEl) bundleSuggestionEl.hidden = true;

      // Image reading is the fragile path. Keep the uploaded screenshot so the
      // trader can retry the exact same chart, or choose the pair scanner
      // explicitly. The failed scan was refunded server-side.
      if (imageFile && err.code !== "no_credits" && err.code !== "account_suspended") {
        if (scanView) scanView.classList.remove("view-scan--result");
        clearFormError();
        const reason = err.name === "AbortError"
          ? "The server took too long to start the scan."
          : String(err.message || "").replace(/\s+/g, " ").trim().slice(0, 140);
        errorText.textContent = reason
          ? `The image reader failed: ${reason}. Your image is still here — try again, or use Pick a pair instead.`
          : "The image reader failed. Your image is still here — try again, or use Pick a pair instead.";
        if (imageFallbackBtn) imageFallbackBtn.hidden = false;
        showState("error");
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }

      if (err.name === "AbortError") {
        errorText.textContent = imageFile
          ? "The image scan took too long. Use Pick a pair for an instant read, or try again."
          : "The scan took too long. Please try again — you were not charged twice.";
      } else if (err.code === "no_credits") {
        errorText.innerHTML = "";
        errorText.appendChild(document.createTextNode("You're out of free scans for today and have no credits left. "));
        const link = document.createElement("a");
        link.href = "#credits";
        link.className = "error-link";
        link.textContent = "Buy more credits →";
        errorText.appendChild(link);
        suggestBundleFromUsage();
        showScanPaywall();
      } else if (err.name === "TypeError" && /fetch|network/i.test(err.message || "")) {
        // The browser's raw fetch failure (offline, DNS, no connection) —
        // never surface "Failed to fetch" verbatim.
        errorText.textContent = "Couldn't reach Vertex. Check your internet connection and try again.";
      } else {
        errorText.textContent = err.message || "Something went wrong. Please try again.";
      }
      if (imageFallbackBtn) imageFallbackBtn.hidden = !imageFile;
      showState("error");
    } finally {
      clearTimeout(timeoutId);
      scanInFlight = false;
      setLoadingUI(false);
    }
  }

  function setLoadingUI(isLoading) {
    scanBtn.disabled = isLoading;
    scanBtn.classList.toggle("is-loading", isLoading);
  }

  // The output card sits below the upload form and is not drawn until a scan
  // starts, so bring it into view whenever it changes or it lands off screen.
  function showState(name) {
    stateEmpty.hidden = name !== "empty";
    stateLoading.hidden = name !== "loading";
    stateResult.hidden = name !== "result";
    stateError.hidden = name !== "error";
    if (imageFallbackBtn && name !== "error") imageFallbackBtn.hidden = true;

    outputPanel.classList.toggle("is-idle", name === "empty");
    // Full-screen takeover while a scan is in flight (see .scanning in
    // style.css); dropped the moment it resolves to result or error.
    // body.scanning uses position:fixed to stop the page from scrolling or
    // bouncing behind the HUD on mobile — that removes the page from normal
    // flow, so we save/restore the real scroll position around it to avoid
    // a visible jump when the scan finishes.
    var isLoading = name === "loading";
    var wasLoading = document.body.classList.contains("scanning");
    if (isLoading && !wasLoading) {
      document.body.dataset.scrollLock = String(window.scrollY || window.pageYOffset || 0);
      document.body.style.top = "-" + document.body.dataset.scrollLock + "px";
      document.body.classList.add("scanning");
    } else if (!isLoading && wasLoading) {
      document.body.classList.remove("scanning");
      var y = parseInt(document.body.dataset.scrollLock || "0", 10);
      document.body.style.top = "";
      window.scrollTo(0, y);
    }
    if (name !== "empty" && name !== "loading") {
      outputPanel.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  // --------------------------------------------------------------
  // Render
  // --------------------------------------------------------------
  // --------------------------------------------------------------
  // What's new. A hand-maintained list — newest entry first — rather than
  // pulled from git history, so it only ever shows things actually worth
  // telling a user about, in their own words.
  // --------------------------------------------------------------
  const CHANGELOG = [
    { date: "2026-10-23", title: "Trade journal", body: "Log your own trades — pair, direction, entry, notes — close them out as win/loss/breakeven, and see your real win rate and total P&L. Fully private, just like your scan history." },
    { date: "2026-10-23", title: "\"Log this trade\" from a scan", body: "One tap on any scan result pre-fills the journal with the pair, direction and entry price — no retyping." },
    { date: "2026-10-23", title: "Win rate by pair + best session", body: "The journal now shows which pairs you actually trade best, and which forex session (Sydney, Tokyo, London, New York) your win rate is highest in — from your own history." },
    { date: "2026-10-23", title: "Currency bias heatmap", body: "History now shows a quick heatmap of which currencies have leaned strong or weak across your own past scans." },
    { date: "2026-10-23", title: "Daily scan streak", body: "A small streak badge now shows up once you've scanned two days running — keep it going." },
    { date: "2026-10-23", title: "Export everything", body: "Download your scan history, journal, and your full account data as CSV or JSON straight from History, Journal, and Settings." },
    { date: "2026-10-23", title: "Delete scan history", body: "You can now remove any past scan from your History with one tap." },
    { date: "2026-10-23", title: "Full-screen scan HUD", body: "The loading screen while Vertex builds your plan now takes over the whole screen, holds rock-steady on mobile, and shows an AI scan-ring animation instead of the old bouncing candles." },
    { date: "2026-10-23", title: "Risk:reward on every plan", body: "Each trade plan now shows its risk:reward ratio (e.g. 1:2.4) right next to stop loss and take profit." },
    { date: "2026-10-23", title: "Confidence, explained", body: "Tap \"Why this confidence score?\" on any result to see exactly what pushed the score up or down." },
    { date: "2026-10-23", title: "Pin your favorite pairs", body: "Star a pair in History to pin it as a quick-filter chip, plus a new search box to find any past scan fast." },
    { date: "2026-10-22", title: "Redesigned admin command center", body: "A full sidebar rebuild with a system health banner that flags problems automatically — no more digging through logs." },
    { date: "2026-10-22", title: "Q2 got an upgrade", body: "Q2's chat panel now has a whole new look and feel to go with its sharper personality." }
  ];

  async function loadWhatsNew() {
    const wrap = document.getElementById("whats-new-list");
    if (!wrap || wrap.dataset.rendered) return;
    wrap.innerHTML = "";
    CHANGELOG.forEach((entry) => {
      const item = document.createElement("div");
      item.className = "whats-new-item";
      const date = document.createElement("span");
      date.className = "whats-new-item__date";
      try {
        date.textContent = new Date(entry.date + "T00:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
      } catch {
        date.textContent = entry.date;
      }
      const title = document.createElement("h3");
      title.className = "whats-new-item__title";
      title.textContent = entry.title;
      const body = document.createElement("p");
      body.className = "whats-new-item__body";
      body.textContent = entry.body;
      item.appendChild(date);
      item.appendChild(title);
      item.appendChild(body);
      wrap.appendChild(item);
    });
    wrap.dataset.rendered = "1";
  }

  // --------------------------------------------------------------
  // Trade journal: the user's own private trade log, independent of Vertex
  // scans. Simple CRUD against /api/journal.
  // --------------------------------------------------------------
  let journalItems = [];

  async function loadJournal() {
    const summary = document.getElementById("journal-summary");
    const emptyEl = document.getElementById("journal-empty");
    const listEl = document.getElementById("journal-list");
    try {
      const session = await Auth.getSession();
      if (!session) return;
      const res = await fetch("/api/journal", { headers: { Authorization: `Bearer ${session.access_token}` } });
      if (!res.ok) return;
      const data = await res.json();
      journalItems = Array.isArray(data.items) ? data.items : [];
      renderJournal();
    } catch {
      // Best-effort.
    }
  }

  function renderJournal() {
    const summary = document.getElementById("journal-summary");
    const emptyEl = document.getElementById("journal-empty");
    const listEl = document.getElementById("journal-list");
    const countEl = document.getElementById("journal-stat-count");
    const winrateEl = document.getElementById("journal-stat-winrate");
    const pnlEl = document.getElementById("journal-stat-pnl");

    const exportBtn = document.getElementById("journal-export-btn");
    const byPairWrap = document.getElementById("journal-by-pair-wrap");
    const searchWrap = document.getElementById("journal-search-wrap");
    if (journalItems.length === 0) {
      summary.hidden = true;
      emptyEl.hidden = false;
      listEl.hidden = true;
      if (exportBtn) exportBtn.hidden = true;
      if (byPairWrap) byPairWrap.hidden = true;
      if (searchWrap) searchWrap.hidden = true;
      return;
    }
    emptyEl.hidden = true;
    listEl.hidden = false;
    summary.hidden = false;
    if (exportBtn) exportBtn.hidden = false;
    if (searchWrap) searchWrap.hidden = false;
    renderJournalByPair();
    renderJournalSessionInsight();
    renderJournalStaleReminder();

    const closed = journalItems.filter((t) => t.result !== "open");
    const wins = closed.filter((t) => t.result === "win").length;
    const winRate = closed.length > 0 ? Math.round((wins / closed.length) * 100) : null;
    const totalPnl = journalItems.reduce((sum, t) => sum + (typeof t.pnl === "number" ? t.pnl : 0), 0);

    countEl.textContent = String(journalItems.length);
    winrateEl.textContent = winRate === null ? "—" : winRate + "%";
    pnlEl.textContent = (totalPnl >= 0 ? "+" : "") + totalPnl.toFixed(2);
    pnlEl.style.color = totalPnl > 0 ? "var(--bull)" : totalPnl < 0 ? "var(--bear)" : "";

    const searchInput = document.getElementById("journal-search");
    const resultFilter = document.getElementById("journal-result-filter");
    const q = searchInput ? searchInput.value.trim().toLowerCase() : "";
    const resultQ = resultFilter ? resultFilter.value : "";
    const filteredItems = journalItems.filter((t) => {
      if (q && !(t.pair || "").toLowerCase().includes(q)) return false;
      if (resultQ && t.result !== resultQ) return false;
      return true;
    });

    listEl.innerHTML = "";
    if (filteredItems.length === 0) {
      const none = document.createElement("div");
      none.className = "history-empty";
      none.textContent = "No trades match that filter.";
      listEl.appendChild(none);
      return;
    }
    filteredItems.forEach((t) => {
      const row = document.createElement("div");
      row.className = "journal-row";
      let when = "";
      try { when = relativeTime(t.created_at); } catch {}

      const RESULT_LABELS = { open: "Open", win: "Win", loss: "Loss", breakeven: "B/E" };
      row.innerHTML = `
        <div class="journal-row__main">
          <span class="signal-tag ${t.direction === "buy" ? "signal-tag--buy" : "signal-tag--sell"}">${t.direction === "buy" ? "Buy" : "Sell"}</span>
          <span class="journal-row__pair"></span>
          <span class="journal-row__date">${when}</span>
        </div>
        <div class="journal-row__actions"></div>
      `;
      row.querySelector(".journal-row__pair").textContent = t.pair;

      const editWrap = document.createElement("div");
      editWrap.className = "journal-row__edit";
      editWrap.hidden = true;
      editWrap.innerHTML = `
        <input type="number" step="any" class="input journal-row__edit-entry" placeholder="Entry price">
        <textarea class="input journal-row__edit-notes" rows="2" maxlength="1000" placeholder="Notes" style="resize: vertical; font-family: inherit;"></textarea>
        <button type="button" class="scan-btn journal-row__edit-save" style="padding: 8px 16px; font-size: 13px;">Save</button>
      `;
      editWrap.querySelector(".journal-row__edit-entry").value = t.entry ?? "";
      editWrap.querySelector(".journal-row__edit-notes").value = t.notes || "";
      editWrap.querySelector(".journal-row__edit-save").addEventListener("click", async () => {
        const entry = editWrap.querySelector(".journal-row__edit-entry").value;
        const notes = editWrap.querySelector(".journal-row__edit-notes").value;
        try {
          const session = await Auth.getSession();
          if (!session) return;
          await fetch(`/api/journal/${t.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
            body: JSON.stringify({ entry: entry === "" ? null : entry, notes })
          });
          loadJournal();
        } catch { /* ignore */ }
      });

      const actions = row.querySelector(".journal-row__actions");
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "history-pin-btn";
      editBtn.setAttribute("aria-label", "Edit entry");
      editBtn.textContent = "✎";
      editBtn.addEventListener("click", () => {
        editWrap.hidden = !editWrap.hidden;
      });
      actions.appendChild(editBtn);
      if (t.result === "open") {
        const select = document.createElement("select");
        select.className = "input journal-row__select";
        select.innerHTML = '<option value="">Close as…</option><option value="win">Win</option><option value="loss">Loss</option><option value="breakeven">Breakeven</option>';
        select.addEventListener("change", async () => {
          if (!select.value) return;
          try {
            const session = await Auth.getSession();
            if (!session) return;
            await fetch(`/api/journal/${t.id}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
              body: JSON.stringify({ result: select.value })
            });
            loadJournal();
          } catch {
            select.value = "";
          }
        });
        actions.appendChild(select);
      } else {
        const tag = document.createElement("span");
        tag.className = "journal-row__result journal-row__result--" + t.result;
        tag.textContent = RESULT_LABELS[t.result] || t.result;
        actions.appendChild(tag);
      }

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "history-pin-btn";
      delBtn.setAttribute("aria-label", "Delete entry");
      delBtn.textContent = "✕";
      delBtn.addEventListener("click", async () => {
        try {
          const session = await Auth.getSession();
          if (!session) return;
          await fetch(`/api/journal/${t.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${session.access_token}` } });
          loadJournal();
        } catch { /* ignore */ }
      });
      actions.appendChild(delBtn);
      row.appendChild(editWrap);

      listEl.appendChild(row);
    });
  }

  // Gentle nudge for trades left marked "open" a while — so win-rate stats
  // stay accurate instead of quietly drifting as old trades pile up unlogged.
  function renderJournalStaleReminder() {
    const el = document.getElementById("journal-stale-reminder");
    if (!el) return;
    const staleCutoff = Date.now() - 3 * 24 * 60 * 60 * 1000;
    const staleCount = journalItems.filter((t) => {
      if (t.result !== "open") return false;
      const created = new Date(t.created_at).getTime();
      return !isNaN(created) && created < staleCutoff;
    }).length;
    if (staleCount === 0) {
      el.hidden = true;
      return;
    }
    el.textContent = `You have ${staleCount} trade${staleCount === 1 ? "" : "s"} still marked "open" from 3+ days ago — update the result so your win rate stays accurate.`;
    el.hidden = false;
  }

  function renderJournalByPair() {
    const wrap = document.getElementById("journal-by-pair-wrap");
    const listEl = document.getElementById("journal-by-pair-list");
    if (!wrap || !listEl) return;

    const byPair = {}; // pair -> { wins, closed }
    journalItems.forEach((t) => {
      if (t.result === "open") return;
      if (!byPair[t.pair]) byPair[t.pair] = { wins: 0, closed: 0 };
      byPair[t.pair].closed += 1;
      if (t.result === "win") byPair[t.pair].wins += 1;
    });

    const pairs = Object.keys(byPair);
    if (pairs.length === 0) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;

    const rows = pairs
      .map((pair) => {
        const s = byPair[pair];
        const pct = Math.round((s.wins / s.closed) * 100);
        return { pair, pct, closed: s.closed };
      })
      .sort((a, b) => b.pct - a.pct);

    listEl.innerHTML = "";
    rows.forEach((row) => {
      const strong = row.pct >= 55;
      const weak = row.pct < 40;
      const line = document.createElement("div");
      line.className = "currency-bias-row";
      line.innerHTML = `
        <span class="currency-bias-row__code"></span>
        <span class="currency-bias-row__bar"><span class="currency-bias-row__fill" style="width:${row.pct}%"></span></span>
        <span class="currency-bias-row__label"></span>
      `;
      line.querySelector(".currency-bias-row__code").textContent = row.pair;
      const fillEl = line.querySelector(".currency-bias-row__fill");
      fillEl.style.background = strong ? "var(--bull)" : weak ? "var(--bear)" : "var(--text-faint)";
      line.querySelector(".currency-bias-row__label").textContent = `${row.pct}% (${row.closed})`;
      listEl.appendChild(line);
    });
  }

  // Which session(s) the user's closed trades land in best, purely from
  // their own journal — a trade's hour can fall in more than one open
  // session (London/New York overlap, say), so it's counted toward each.
  // Only shown once there's enough closed trades to mean anything.
  const SESSION_LABELS = { sydney: "Sydney", tokyo: "Tokyo", london: "London", newyork: "New York" };
  function renderJournalSessionInsight() {
    const el = document.getElementById("journal-session-insight");
    if (!el) return;
    const closed = journalItems.filter((t) => t.result === "win" || t.result === "loss");
    if (closed.length < 5) {
      el.hidden = true;
      return;
    }
    const tally = { sydney: { wins: 0, total: 0 }, tokyo: { wins: 0, total: 0 }, london: { wins: 0, total: 0 }, newyork: { wins: 0, total: 0 } };
    closed.forEach((t) => {
      let hour;
      try { hour = new Date(t.created_at).getUTCHours(); } catch { return; }
      Object.keys(tally).forEach((session) => {
        if (isSessionOpen(session, hour)) {
          tally[session].total += 1;
          if (t.result === "win") tally[session].wins += 1;
        }
      });
    });
    const ranked = Object.keys(tally)
      .map((session) => ({ session, ...tally[session], pct: tally[session].total > 0 ? tally[session].wins / tally[session].total : -1 }))
      .filter((s) => s.total >= 3)
      .sort((a, b) => b.pct - a.pct);
    if (ranked.length === 0) {
      el.hidden = true;
      return;
    }
    const best = ranked[0];
    const pct = Math.round(best.pct * 100);
    el.textContent = `Your best session so far: ${SESSION_LABELS[best.session]} (${pct}% win rate across ${best.total} closed trades) — based only on your own journal.`;
    el.hidden = false;
  }

  // Shared CSV download helper — client-side only, from data already loaded
  // for whichever tab is exporting (Journal, History, ...).
  function downloadCsv(items, headers, filename) {
    if (!items || items.length === 0) return;
    const csvEscape = (v) => {
      const s = v === null || v === undefined ? "" : String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [headers.join(",")];
    items.forEach((row) => {
      lines.push(headers.map((h) => csvEscape(row[h])).join(","));
    });
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  const journalSearchInput = document.getElementById("journal-search");
  const journalResultFilter = document.getElementById("journal-result-filter");
  if (journalSearchInput) journalSearchInput.addEventListener("input", renderJournal);
  if (journalResultFilter) journalResultFilter.addEventListener("change", renderJournal);

  const journalExportBtn = document.getElementById("journal-export-btn");
  if (journalExportBtn) {
    journalExportBtn.addEventListener("click", () => {
      downloadCsv(
        journalItems,
        ["pair", "direction", "entry", "exit", "result", "pnl", "notes", "created_at"],
        "vertex-trade-journal.csv"
      );
    });
  }

  const journalForm = document.getElementById("journal-form");
  if (journalForm) {
    journalForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const pair = document.getElementById("journal-pair").value.trim();
      const direction = document.getElementById("journal-direction").value;
      const entry = document.getElementById("journal-entry").value;
      const notes = document.getElementById("journal-notes").value.trim();
      const submitBtn = document.getElementById("journal-submit-btn");
      const statusEl = document.getElementById("journal-status");
      if (!pair) return;

      submitBtn.disabled = true;
      submitBtn.classList.add("is-loading");
      statusEl.hidden = true;
      try {
        const session = await Auth.getSession();
        if (!session) return toLogin();
        const res = await fetch("/api/journal", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ pair, direction, entry: entry || null, notes: notes || null })
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          statusEl.textContent = (data && data.error) || "Could not save that trade.";
          statusEl.classList.add("credits-status--error");
          statusEl.hidden = false;
          return;
        }
        journalForm.reset();
        document.getElementById("journal-direction").value = "buy";
        loadJournal();
      } catch {
        statusEl.textContent = "Could not reach the server.";
        statusEl.classList.add("credits-status--error");
        statusEl.hidden = false;
      } finally {
        submitBtn.disabled = false;
        submitBtn.classList.remove("is-loading");
      }
    });
  }

  const TF_LABELS = {
    M1: "1 minute", M5: "5 minutes", M15: "15 minutes", M30: "30 minutes",
    H1: "1 hour", H4: "4 hours",
    D1: "1 day", W1: "1 week", MN1: "1 month"
  };

  // Tickers mean nothing to a first-time visitor — pair them with a plain
  // name wherever a symbol is shown back to the user.
  const SYMBOL_NAMES = {
    XAUUSD: "Gold", EURUSD: "Euro / Dollar", GBPUSD: "Pound / Dollar",
    BTCUSD: "Bitcoin", US30: "Dow Jones", NAS100: "Nasdaq 100"
  };
  // Pulls the currency codes relevant to a scanned pair (EURUSD -> EUR, USD;
  // XAUUSD -> XAU, USD) so the result page can show only the news events
  // that actually matter for this chart, not the whole day's calendar.
  function currenciesForPair(pair) {
    if (!pair) return [];
    const s = String(pair).toUpperCase().replace(/[^A-Z]/g, "");
    if (s.length === 6) return [s.slice(0, 3), s.slice(3, 6)];
    if (s.includes("XAU")) return ["XAU", "USD"];
    if (s.includes("XAG")) return ["XAG", "USD"];
    if (/^(US30|US500|USTEC|NAS100|SPX500|DJ30)/.test(s)) return ["USD"];
    return [];
  }

  let pairNewsCache = { ts: 0, events: null };
  const PAIR_NEWS_CACHE_MS = 2 * 60 * 1000;

  async function renderPairNews(pairGuess) {
    const wrap = document.getElementById("res-news-wrap");
    const list = document.getElementById("res-news-list");
    if (!wrap || !list) return;

    const currencies = currenciesForPair(pairGuess);
    if (currencies.length === 0) {
      wrap.hidden = true;
      return;
    }

    try {
      if (!pairNewsCache.events || Date.now() - pairNewsCache.ts > PAIR_NEWS_CACHE_MS) {
        const session = await Auth.getSession();
        if (!session) { wrap.hidden = true; return; }
        const res = await fetch("/api/news/calendar", {
          headers: { Authorization: `Bearer ${session.access_token}` }
        });
        if (!res.ok) { wrap.hidden = true; return; }
        const data = await res.json();
        pairNewsCache = { ts: Date.now(), events: Array.isArray(data.events) ? data.events : [] };
      }

      const relevant = pairNewsCache.events.filter((ev) => currencies.includes(String(ev.currency || "").toUpperCase()));
      if (relevant.length === 0) {
        wrap.hidden = true;
        return;
      }

      list.innerHTML = "";
      relevant.slice(0, 4).forEach((ev) => {
        const row = document.createElement("div");
        row.className = "result-news__row" + (ev.big ? " result-news__row--big" : "");
        let time = "—";
        try { time = new Date(ev.date).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }); } catch {}
        row.innerHTML =
          `<span class="result-news__time">${time}</span>` +
          `<span class="result-news__name">${escapeHtmlClient(ev.event_name || "Event")}</span>` +
          `<span class="result-news__currency">${escapeHtmlClient(ev.currency || "")}</span>`;
        list.appendChild(row);
      });
      wrap.hidden = false;
    } catch {
      wrap.hidden = true;
    }
  }

  // Position-size calculator: account balance + risk % + the plan's own
  // stop distance -> a suggested lot size. Inputs persist in localStorage
  // (per-device convenience, not account data) so a user doesn't re-type
  // their balance on every single scan.
  const RISK_CALC_KEY = "vertex_risk_calc_inputs";
  function loadRiskCalcInputs() {
    try {
      const raw = localStorage.getItem(RISK_CALC_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }
  function saveRiskCalcInputs(obj) {
    try { localStorage.setItem(RISK_CALC_KEY, JSON.stringify(obj)); } catch { /* ignore */ }
  }

  function setupRiskCalculator(entry, sl, digits) {
    const wrap = document.getElementById("res-risk-calc-wrap");
    const balanceInput = document.getElementById("risk-calc-balance");
    const pctInput = document.getElementById("risk-calc-pct");
    const pipValueInput = document.getElementById("risk-calc-pipvalue");
    const output = document.getElementById("risk-calc-output");
    if (!wrap) return;

    const entryVal = entry && typeof entry.entry_raw === "number" ? entry.entry_raw : null;
    const slVal = sl && typeof sl.value_raw === "number" ? sl.value_raw : null;
    if (entryVal === null || slVal === null) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;

    const saved = loadRiskCalcInputs();
    if (!balanceInput.dataset.wired) {
      balanceInput.value = saved.balance || "";
      pctInput.value = saved.pct || "1";
      pipValueInput.value = saved.pipValue || "10";
      [balanceInput, pctInput, pipValueInput].forEach((el) => {
        el.addEventListener("input", () => {
          saveRiskCalcInputs({ balance: balanceInput.value, pct: pctInput.value, pipValue: pipValueInput.value });
          compute();
        });
      });
      balanceInput.dataset.wired = "1";
    }

    // Pip size heuristic: FXSynapse's "digits" is decimal places quoted
    // (e.g. 5 for EURUSD's 1.08523, 3 for USDJPY's 148.523) — the pip is
    // one order of magnitude coarser than the last quoted decimal.
    const pipSize = typeof digits === "number" && digits >= 1 ? Math.pow(10, -(digits - 1)) : 0.0001;

    function compute() {
      const balance = parseFloat(balanceInput.value);
      const pct = parseFloat(pctInput.value);
      const pipValue = parseFloat(pipValueInput.value);
      const distancePrice = Math.abs(entryVal - slVal);
      const distancePips = distancePrice / pipSize;

      if (!balance || !pct || !pipValue || distancePips <= 0) {
        output.innerHTML = '<p class="risk-calc__hint">Enter your balance and risk % to see a suggested position size.</p>';
        return;
      }

      const riskAmount = balance * (pct / 100);
      const lots = riskAmount / (distancePips * pipValue);

      output.innerHTML = `
        <div class="risk-calc__row"><span>Stop distance</span><strong>${distancePips.toFixed(1)} pips</strong></div>
        <div class="risk-calc__row"><span>You're risking</span><strong>$${riskAmount.toFixed(2)}</strong></div>
        <div class="risk-calc__row risk-calc__row--highlight"><span>Suggested size</span><strong>${lots.toFixed(2)} lots</strong></div>
      `;
    }
    compute();
  }

  // "3h ago" style relative time for scanning a list fast; falls back to a
  // short date once something is old enough that "X days ago" stops helping.
  function relativeTime(iso) {
    const date = new Date(iso);
    const diffMs = Date.now() - date.getTime();
    if (isNaN(diffMs)) return "";
    const mins = Math.floor(diffMs / 60000);
    if (mins < 1) return "Just now";
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  function friendlySymbol(sym) {
    if (!sym) return sym;
    const name = SYMBOL_NAMES[String(sym).toUpperCase()];
    return name ? `${name} (${sym})` : sym;
  }

  // --------------------------------------------------------------
  // Live candlestick chart. Built on the bars the scan itself read, so it
  // always matches what the analysis below it is talking about — not a
  // separately-polled "live" feed running on its own.
  // --------------------------------------------------------------
  let liveChart = null;
  let liveCandleSeries = null;
  let chartResizeObserver = null;

  function cssVar(name, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }

  function ensureChart(container) {
    if (liveChart) return liveChart;
    const LWC = window.LightweightCharts;
    if (!LWC) return null;

    liveChart = LWC.createChart(container, {
      autoSize: true,
      layout: {
        background: { type: "solid", color: "transparent" },
        textColor: cssVar("--text-faint", "#8A8199"),
        fontFamily: "Inter, sans-serif",
        fontSize: 11
      },
      grid: {
        vertLines: { color: cssVar("--border-soft", "rgba(255,255,255,0.06)") },
        horzLines: { color: cssVar("--border-soft", "rgba(255,255,255,0.06)") }
      },
      rightPriceScale: { borderColor: cssVar("--border-soft", "rgba(255,255,255,0.08)") },
      timeScale: { borderColor: cssVar("--border-soft", "rgba(255,255,255,0.08)"), timeVisible: true, secondsVisible: false },
      crosshair: { mode: LWC.CrosshairMode.Normal }
    });

    liveCandleSeries = liveChart.addCandlestickSeries({
      upColor: cssVar("--bull", "#3FBF8A"),
      downColor: cssVar("--bear", "#E25C63"),
      borderUpColor: cssVar("--bull", "#3FBF8A"),
      borderDownColor: cssVar("--bear", "#E25C63"),
      wickUpColor: cssVar("--bull", "#3FBF8A"),
      wickDownColor: cssVar("--bear", "#E25C63")
    });

    if (!chartResizeObserver && window.ResizeObserver) {
      chartResizeObserver = new ResizeObserver(() => liveChart && liveChart.timeScale().fitContent());
      chartResizeObserver.observe(container);
    }

    return liveChart;
  }

  // Key levels arrive as human strings ("1.0850", "1.0800 – 1.0820",
  // "Resistance: 1.09"). Pull the first usable number so the chart can draw
  // a line for it; anything unreadable is simply skipped.
  function firstNumericLevel(levels) {
    if (!Array.isArray(levels)) return null;
    for (const raw of levels) {
      const match = String(raw).replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
      if (!match) continue;
      const n = parseFloat(match[0]);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return null;
  }

  function priceLine(series, value, color, title) {
    if (typeof value !== "number" || Number.isNaN(value)) return;
    // On a phone the labels for nearby levels overlap into an unreadable smear
    // across the candles — the chart is drawn on a canvas, so no CSS can wrap
    // them. The plan below the chart already prints every number, so the lines
    // stay (they show where the levels sit) and only their labels are dropped.
    const wideEnough = window.matchMedia("(min-width: 768px)").matches;
    series.createPriceLine({
      price: value,
      color,
      lineWidth: 1,
      lineStyle: window.LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: wideEnough,
      title: wideEnough ? title : ""
    });
  }

  function priceRange(text) {
    const nums = (String(text || "").replace(/,/g, "").match(/-?\d+(?:\.\d+)?/g) || [])
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0);
    if (!nums.length) return null;
    if (nums.length === 1) return { low: nums[0], high: nums[0], mid: nums[0] };
    const low = Math.min(nums[0], nums[1]);
    const high = Math.max(nums[0], nums[1]);
    return { low, high, mid: (low + high) / 2 };
  }

  // Expand / collapse the live chart on a phone. The chart is created with
  // autoSize, so changing the container height is enough — it re-measures on
  // its own and the price lines stay where they were.
  const chartExpandBtn = document.getElementById("res-chart-expand");
  const chartWrapEl = document.getElementById("res-chart-wrap");
  if (chartExpandBtn && chartWrapEl) {
    chartExpandBtn.addEventListener("click", () => {
      const open = chartWrapEl.classList.toggle("is-expanded");
      chartExpandBtn.textContent = open ? "Collapse" : "Expand";
      chartExpandBtn.setAttribute("aria-expanded", String(open));
    });
  }

  function priceNum(v) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string") {
      const m = v.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
      return m ? Number(m[0]) : null;
    }
    return null;
  }

  function renderChart(a, timeframe) {
    const wrap = document.getElementById("res-chart-wrap");
    const fallbackEl = document.getElementById("res-chart-fallback");
    const candles = Array.isArray(a.candles) ? a.candles : [];

    const setFallback = (msg) => {
      if (!fallbackEl) return;
      fallbackEl.textContent = msg || "";
      fallbackEl.hidden = !msg;
    };

    const titleEl = document.querySelector(".chart-wrap__title");
    if (titleEl) {
      titleEl.textContent = a.chart_source === "live"
        ? "Live market candles — snapshot at scan time"
        : "Scanned candles — snapshot, not a live feed";
    }

    if (!window.LightweightCharts || candles.length < 2) {
      wrap.hidden = true;
      setFallback(
        a.source === "image"
          ? "Live chart unavailable for this scan — the price feed returned no candles for this pair."
          : "Chart unavailable — this scan has no saved candles."
      );
      return;
    }

    const container = document.getElementById("res-chart");
    const chart = ensureChart(container);
    if (!chart) {
      wrap.hidden = true;
      return;
    }

    wrap.hidden = false;
    setFallback("");
    liveCandleSeries.setData(candles);

    // Clear old price lines by rebuilding the series rather than tracking
    // handles — simplest thing that can't leak stale lines across scans.
    liveChart.removeSeries(liveCandleSeries);
    liveCandleSeries = liveChart.addCandlestickSeries({
      upColor: cssVar("--bull", "#3FBF8A"),
      downColor: cssVar("--bear", "#E25C63"),
      borderUpColor: cssVar("--bull", "#3FBF8A"),
      borderDownColor: cssVar("--bear", "#E25C63"),
      wickUpColor: cssVar("--bull", "#3FBF8A"),
      wickDownColor: cssVar("--bear", "#E25C63")
    });
    liveCandleSeries.setData(candles);

    const firstEntry = Array.isArray(a.potential_entries) ? a.potential_entries[0] : null;
    const targets = Array.isArray(a.take_profit) ? a.take_profit : [];

    // Levels come from the scan; the candles come from the feed. If a level
    // sits far outside the visible bars (an old screenshot, another broker's
    // pricing) drawing it would squash the whole chart into a sliver, so it is
    // skipped here — the plan below the chart still prints every number.
    let barLow = Infinity;
    let barHigh = -Infinity;
    for (const c of candles) {
      if (typeof c.low === "number" && c.low < barLow) barLow = c.low;
      if (typeof c.high === "number" && c.high > barHigh) barHigh = c.high;
    }
    const span = barHigh - barLow;
    const inRange = (v) =>
      typeof v === "number" &&
      Number.isFinite(v) &&
      (span <= 0 || (v >= barLow - span * 0.35 && v <= barHigh + span * 0.35));
    const drawLevel = (v, color, title) => {
      if (inRange(v)) priceLine(liveCandleSeries, v, color, title);
    };

    drawLevel(firstEntry?.entry_raw ?? priceNum(firstEntry?.entry_zone), cssVar("--accent", "#E0618F"), "Entry");
    drawLevel(a.stop_loss?.value_raw ?? priceNum(a.stop_loss?.suggestion), cssVar("--bear", "#E25C63"), "Stop");
    targets.slice(0, 3).forEach((t, i) => {
      drawLevel(t?.target_raw ?? priceNum(t?.target), cssVar("--bull", "#3FBF8A"), "TP" + (i + 1));
    });

    const lastClose = candles.length ? candles[candles.length - 1].close : null;
    const metaEl = document.getElementById("res-chart-meta");
    if (metaEl) {
      const lc = candles[candles.length - 1] || {};
      const d = typeof a.digits === "number" ? a.digits : 2;
      const f = (n) => (typeof n === "number" ? n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) : "—");
      metaEl.textContent = `${a.pair_guess || ""}${timeframe ? " · " + timeframe : ""} · ${a.chart_source === "live" ? "Our feed" : "Scanned"} — O ${f(lc.open)}  H ${f(lc.high)}  L ${f(lc.low)}  C ${f(lc.close)}`;
    }

    // Key levels: label by side of price (Resistance above, Support below).
    const keyLevels = Array.isArray(a.market_structure?.key_levels) ? a.market_structure.key_levels : [];
    keyLevels.slice(0, 2).forEach((txt) => {
      const r = priceRange(txt);
      if (!r) return;
      const label = typeof lastClose === "number" ? (r.mid >= lastClose ? "Resistance" : "Support") : "Key level";
      drawLevel(r.mid, cssVar("--accent-dim", "#A4652C"), label);
    });

    // Smart-money zones from the scan, drawn as labelled levels (OB / FVG / liquidity).
    const concepts = a.concepts || {};
    (Array.isArray(concepts.order_blocks) ? concepts.order_blocks : []).slice(0, 2).forEach((txt) => {
      const r = priceRange(txt);
      if (!r) return;
      const bull = /bull/i.test(txt);
      drawLevel(r.mid, bull ? cssVar("--bull", "#3FBF8A") : cssVar("--bear", "#E25C63"), bull ? "Bullish OB" : "Bearish OB");
    });
    (Array.isArray(concepts.fvgs) ? concepts.fvgs : []).slice(0, 2).forEach((txt) => {
      const r = priceRange(txt);
      if (!r) return;
      const bull = /bull/i.test(txt);
      drawLevel(r.mid, cssVar("--bull", "#3FBF8A"), bull ? "Bullish FVG" : "Bearish FVG");
    });
    (Array.isArray(concepts.liquidity_sweeps) ? concepts.liquidity_sweeps : []).slice(0, 2).forEach((txt) => {
      const r = priceRange(txt);
      if (!r) return;
      drawLevel(r.mid, cssVar("--accent", "#E8A24A"), "Liquidity");
    });

    let swingLow = null;
    let swingHigh = null;
    for (const c of candles) {
      if (typeof c.low === "number" && (swingLow === null || c.low < swingLow)) swingLow = c.low;
      if (typeof c.high === "number" && (swingHigh === null || c.high > swingHigh)) swingHigh = c.high;
    }
    drawLevel(swingLow, cssVar("--bear", "#E25C63"), "Low");
    drawLevel(swingHigh, cssVar("--bull", "#3FBF8A"), "High");

    liveChart.timeScale().fitContent();
  }

  // Builds the Entry / Key level / Target / Low / High strip — the five labels
  // the cover page shows. Each pill is independent: if a scan has no real
  // number for one of them, that pill hides rather than showing a fake dash.
  function renderKeyline(a) {
    const strip = document.getElementById("res-keyline");
    if (!strip) return;

    const firstEntry = Array.isArray(a.potential_entries) ? a.potential_entries[0] : null;
    const firstTarget = Array.isArray(a.take_profit) ? a.take_profit[0] : null;
    const stop = a.stop_loss || {};
    const candles = Array.isArray(a.candles) ? a.candles : [];

    let swingLow = null;
    let swingHigh = null;
    for (const c of candles) {
      if (typeof c.low === "number" && (swingLow === null || c.low < swingLow)) swingLow = c.low;
      if (typeof c.high === "number" && (swingHigh === null || c.high > swingHigh)) swingHigh = c.high;
    }

    const keyLevels = a.market_structure && a.market_structure.key_levels;
    const keyLevelText = Array.isArray(keyLevels) && keyLevels.length ? String(keyLevels[0]).trim() : null;

    const rows = [
      ["entry", firstEntry && firstEntry.entry_raw, firstEntry && firstEntry.entry_zone],
      ["stop", stop.value_raw, stop.suggestion],
      ["target", firstTarget && firstTarget.target_raw, firstTarget && firstTarget.target],
      ["level", firstNumericLevel(keyLevels), keyLevelText],
      ["low", swingLow, null],
      ["high", swingHigh, null]
    ];

    let any = false;
    for (const [key, num, fallback] of rows) {
      const item = document.getElementById("res-keyline-" + key + "-item");
      const valueEl = document.getElementById("res-keyline-" + key);
      if (!item || !valueEl) continue;

      let text = null;
      if (typeof num === "number" && Number.isFinite(num)) text = fmtRaw(num);
      else if (typeof fallback === "string" && fallback.trim()) text = fallback.trim();
      else if (typeof fallback === "number" && Number.isFinite(fallback)) text = fmtRaw(fallback);

      if (text) {
        valueEl.textContent = text;
        item.hidden = false;
        any = true;
      } else {
        valueEl.textContent = "";
        item.hidden = true;
      }
    }

    strip.hidden = !any;
  }

  let lastResultForCopy = null;

  function strategyCard(title, whatItLooksAt) {
    const card = document.createElement("article");
    card.className = "strategy-card";
    const head = document.createElement("div");
    head.className = "strategy-card__head";
    const t = document.createElement("h3");
    t.className = "strategy-card__title";
    t.textContent = title;
    head.appendChild(t);
    card.appendChild(head);
    if (whatItLooksAt) card.title = whatItLooksAt;
    return card;
  }

  function strategyStatus(card, state, text) {
    const badge = document.createElement("span");
    badge.className = "strategy-card__badge strategy-card__badge--" + state;
    badge.textContent = state === "ok" ? "Evidence" : "Insufficient";
    card.querySelector(".strategy-card__head").appendChild(badge);
    const body = document.createElement("div");
    body.className = "strategy-card__body";
    body.textContent = text;
    card.appendChild(body);
  }

  function strategyList(card, items) {
    const list = document.createElement("ul");
    list.className = "strategy-card__list";
    if (Array.isArray(items) && items.length) {
      items.slice(0, 4).forEach((it) => {
        const li = document.createElement("li");
        li.textContent = it;
        list.appendChild(li);
      });
    }
    card.appendChild(list);
  }

  function strategyNote(card, label, text) {
    if (!text) return;
    const row = document.createElement("p");
    row.className = "strategy-card__note";
    const b = document.createElement("strong");
    b.textContent = label + " ";
    row.appendChild(b);
    row.appendChild(document.createTextNode(text));
    card.appendChild(row);
  }

  function renderStrategies(a) {
    const grid = document.getElementById("res-strategies");
    if (!grid) return;
    grid.innerHTML = "";

    const structure = a.market_structure || {};
    const keyLevels = Array.isArray(structure.key_levels) ? structure.key_levels : [];
    const concepts = a.concepts || {};
    const breaks = Array.isArray(concepts.breaks) ? concepts.breaks : [];
    const sweeps = Array.isArray(concepts.liquidity_sweeps) ? concepts.liquidity_sweeps : [];
    const orderBlocks = Array.isArray(concepts.order_blocks) ? concepts.order_blocks : [];
    const fvgs = Array.isArray(concepts.fvgs) ? concepts.fvgs : [];
    const equalLevels = Array.isArray(concepts.equal_levels) ? concepts.equal_levels : [];
    const topdown = Array.isArray(a.top_down) ? a.top_down : [];
    const bias = a.market_bias || "";
    const isDirectional = /bull|bear/i.test(bias);
    const invalidation = a.invalidation || "";

    // 1. Market structure
    (function () {
      const card = strategyCard("Market structure", "How the trend is shaping up on this timeframe.");
      if (structure.trend) {
        strategyStatus(card, "ok", structure.trend);
        strategyNote(card, "Confirmation:", isDirectional ? `Bias agrees — ${bias}.` : "Bias is neutral — structure only.");
      } else {
        strategyStatus(card, "none", "No structure data.");
      }
      grid.appendChild(card);
    })();

    // 2. Trend-following
    (function () {
      const card = strategyCard("Trend-following", "Whether price is trending, and which way.");
      if (isDirectional) {
        strategyStatus(card, "ok", `Bias is ${bias}.`);
        const aligned = topdown.filter((td) => td.bias && String(td.bias).toLowerCase() === String(bias).toLowerCase()).length;
        if (topdown.length) strategyNote(card, "Higher timeframes:", `${aligned} of ${topdown.length} agree on bias.`);
        if (invalidation) strategyNote(card, "Invalidation:", invalidation);
      } else {
        strategyStatus(card, "none", "No clear trend (ranging).");
      }
      grid.appendChild(card);
    })();

    // 3. Support & resistance
    (function () {
      const card = strategyCard("Support & resistance", "Key levels where price previously reacted.");
      if (keyLevels.length) {
        strategyStatus(card, "ok", `${keyLevels.length} level(s) found.`);
        strategyList(card, keyLevels);
        strategyNote(card, "Invalidation:", "A level is broken when price closes through it.");
      } else {
        strategyStatus(card, "none", "No key levels.");
      }
      grid.appendChild(card);
    })();

    // 4. Breakout
    (function () {
      const card = strategyCard("Breakout", "Breaks of structure (BOS) in the direction of the trend.");
      const bos = breaks.filter((b) => /BOS/i.test(b));
      if (bos.length) {
        strategyStatus(card, "ok", "Break of structure detected.");
        strategyList(card, bos);
      } else {
        strategyStatus(card, "none", "No break of structure.");
      }
      grid.appendChild(card);
    })();

    // 5. Pullback
    (function () {
      const card = strategyCard("Pullback", "Retraces against the trend before continuation.");
      strategyStatus(card, "none", "Not modelled by this engine.");
      grid.appendChild(card);
    })();

    // 6. Reversal
    (function () {
      const card = strategyCard("Reversal", "Change of character (CHoCH) against the prevailing move.");
      const choch = breaks.filter((b) => /CHoCH/i.test(b));
      if (choch.length) {
        strategyStatus(card, "ok", "Change of character detected.");
        strategyList(card, choch);
      } else {
        strategyStatus(card, "none", "No reversal signal.");
      }
      grid.appendChild(card);
    })();

    // 7. Liquidity
    (function () {
      const card = strategyCard("Liquidity", "Sweeps of resting buy-side / sell-side liquidity.");
      if (sweeps.length) {
        strategyStatus(card, "ok", "Liquidity sweep(s) detected.");
        strategyList(card, sweeps);
      } else {
        strategyStatus(card, "none", "No liquidity sweeps.");
      }
      grid.appendChild(card);
    })();

    // 8. Supply & demand
    (function () {
      const card = strategyCard("Supply & demand", "Order blocks and fair value gaps.");
      const zones = [].concat(orderBlocks, fvgs, equalLevels);
      if (zones.length) {
        strategyStatus(card, "ok", "Order block / FVG zone(s) found.");
        strategyList(card, zones);
      } else {
        strategyStatus(card, "none", "No order blocks or FVGs.");
      }
      grid.appendChild(card);
    })();

    // 9. Multi-timeframe confirmation
    (function () {
      const card = strategyCard("Multi-timeframe", "Whether higher timeframes agree with this read.");
      if (topdown.length) {
        const aligned = topdown.filter((td) => td.bias && String(td.bias).toLowerCase() === String(bias).toLowerCase()).length;
        strategyStatus(card, "ok", `${aligned} of ${topdown.length} higher timeframe(s) agree.`);
        strategyList(card, topdown.map((td) => `${td.timeframe || "—"}: ${td.bias || "—"}${td.zone ? " · " + td.zone : ""}`));
      } else {
        strategyStatus(card, "none", "No higher-timeframe data.");
      }
      grid.appendChild(card);
    })();

    // 10. Bullish / bearish scenario
    (function () {
      const card = strategyCard("Bullish / bearish scenario", "The directional case, if one exists.");
      if (isDirectional) {
        strategyStatus(card, "ok", `${bias} scenario.`);
        if (invalidation) strategyNote(card, "Invalidation:", invalidation);
        strategyNote(card, "Risk:", "A scenario, not a forecast.");
      } else {
        strategyStatus(card, "none", "No directional scenario (neutral).");
      }
      grid.appendChild(card);
    })();

    // Closed by default: the result leads with the live chart and plan; the
    // breakdown is one compact line the trader can open if they want it.
    const okCount = grid.querySelectorAll(".strategy-card__badge--ok").length;
    const noneCount = grid.querySelectorAll(".strategy-card__badge--none").length;
    const summaryEl = document.getElementById("res-strategies-summary");
    if (summaryEl) summaryEl.textContent = `${okCount} evidence · ${noneCount} insufficient — tap to view`;
    const wrapEl = document.getElementById("res-strategies-wrap");
    if (wrapEl) wrapEl.open = false;
  }

  function renderResult(a, timeframe) {
    lastResultForCopy = { a, timeframe };
    syncWatchlistStar();
    renderChart(a, timeframe);
    renderKeyline(a);
    renderStrategies(a);
    document.getElementById("res-pair").textContent = a.pair_guess ? friendlySymbol(a.pair_guess) : "Symbol unclear";
    document.getElementById("res-tf").textContent = timeframe ? (TF_LABELS[timeframe] || timeframe) : "Timeframe not set";

    const biasEl = document.getElementById("res-bias");
    biasEl.textContent = a.market_bias || "Neutral / Ranging";
    biasEl.className = "bias-tag " + biasClass(a.market_bias);

    // The headline call: always a clear verdict, never blank. BUY/SELL when
    // there's an actual directional entry, otherwise an explicit "No trade"
    // badge — so the user is never left guessing why nothing showed up.
    const signalEl = document.getElementById("res-signal");
    const firstEntry = Array.isArray(a.potential_entries) ? a.potential_entries[0] : null;
    const side = (firstEntry?.type || "").toLowerCase();
    if (side === "long" || side === "short") {
      signalEl.textContent = side === "long" ? "Buy" : "Sell";
      signalEl.className = "signal-tag " + (side === "long" ? "signal-tag--buy" : "signal-tag--sell");
    } else {
      signalEl.textContent = "WAIT";
      signalEl.className = "signal-tag signal-tag--wait";
    }
    signalEl.hidden = false;

    document.getElementById("res-confidence").textContent = a.bars ? String(a.bars) : "—";

    renderConfidence(typeof a.confidence === "number" ? a.confidence : null);
    renderConfidenceBreakdown(Array.isArray(a.confidence_breakdown) ? a.confidence_breakdown : null);

    const structure = a.market_structure || {};
    document.getElementById("res-trend").textContent = structure.trend || "Not enough data to describe trend.";

    const patternWrap = document.getElementById("res-pattern-wrap");
    if (structure.chart_pattern) {
      document.getElementById("res-pattern").textContent = structure.chart_pattern;
      patternWrap.hidden = false;
    } else {
      patternWrap.hidden = true;
    }

    const levelsEl = document.getElementById("res-levels");
    levelsEl.innerHTML = "";
    const keyLevels = Array.isArray(structure.key_levels) ? structure.key_levels : [];
    keyLevels.forEach((lvl) => {
      const li = document.createElement("li");
      li.textContent = lvl;
      levelsEl.appendChild(li);
    });

    // Smart-money concepts the engine detected on this scan (order blocks,
    // liquidity sweeps, FVGs, BOS/CHoCH, equal levels). Hidden entirely for
    // image scans and any analysis that didn't carry them.
    const conceptsWrap = document.getElementById("res-concepts-wrap");    const conceptsEl = document.getElementById("res-concepts");
    if (conceptsWrap && conceptsEl) {
      conceptsEl.innerHTML = "";
      const conceptGroups = a.concepts || {};
      const conceptRows = ["order_blocks", "liquidity_sweeps", "fvgs", "breaks", "equal_levels"]
        .flatMap((k) => (Array.isArray(conceptGroups[k]) ? conceptGroups[k] : []));
      if (conceptRows.length) {
        conceptRows.forEach((row) => {
          const li = document.createElement("li");
          li.textContent = row;
          conceptsEl.appendChild(li);
        });
        conceptsWrap.hidden = false;
      } else {
        conceptsWrap.hidden = true;
      }
    }

    // Chart-photo scans come back with the trader's own screenshot marked up:
    // order-block / FVG zones shaded, sweeps and breaks labelled. Pair scans
    // have no image, so this section stays hidden for them.
    const markedWrap = document.getElementById("res-marked-wrap");
    const markedImg = document.getElementById("res-marked-img");
    if (markedWrap && markedImg) {
      if (a.annotated_image) {
        markedImg.src = `data:${a.annotated_mime || "image/png"};base64,${a.annotated_image}`;
        markedWrap.hidden = false;
      } else {
        markedImg.removeAttribute("src");
        markedWrap.hidden = true;
      }
    }

    const entriesEl = document.getElementById("res-entries");
    entriesEl.innerHTML = "";
    const entries = Array.isArray(a.potential_entries) ? a.potential_entries : [];
    if (entries.length === 0) {
      entriesEl.innerHTML = '<p class="result-section__body">No clear entry setup identified on this chart.</p>';
    } else {
      entries.forEach((entry) => {
        entriesEl.appendChild(buildEntryCard(entry));
      });
    }

    const sl = a.stop_loss || {};
    const targets = Array.isArray(a.take_profit) ? a.take_profit : [];

    document.getElementById("res-sl-value").textContent = sl.suggestion || "—";
    renderTpList(firstEntry, sl, targets);
    document.getElementById("res-invalidation").textContent = a.invalidation || "";

    renderRiskReward(firstEntry, sl, targets);
    buildTradeLadder(firstEntry, sl, targets, side);
    renderPairNews(a.pair_guess);
    setupRiskCalculator(firstEntry, sl, a.digits);

    const notesWrap = document.getElementById("res-notes-wrap");
    if (a.notes) {
      document.getElementById("res-notes").textContent = a.notes;
      notesWrap.hidden = false;
    } else {
      notesWrap.hidden = true;
    }

    document.getElementById("res-disclaimer").textContent =
      a.disclaimer || "This is a rule-based technical read of live price data, not financial advice. Always confirm with your own analysis and risk management.";

    const topdownWrap = document.getElementById("res-topdown-wrap");
    const topdownEl = document.getElementById("res-topdown");
    topdownEl.innerHTML = "";
    const topdown = Array.isArray(a.top_down) ? a.top_down : [];
    if (topdown.length === 0) {
      topdownWrap.hidden = true;
    } else {
      topdown.forEach((td) => {
        const row = document.createElement("div");
        row.className = "topdown-row";

        const tf = document.createElement("span");
        tf.className = "topdown-row__tf";
        tf.textContent = td.timeframe || "—";

        const bias = document.createElement("span");
        const biasLower = (td.bias || "").toLowerCase();
        bias.className = "topdown-row__bias" +
          (biasLower.includes("bull") ? " topdown-row__bias--bullish"
            : biasLower.includes("bear") ? " topdown-row__bias--bearish" : "");
        bias.textContent = td.bias || "—";

        const zone = document.createElement("span");
        zone.className = "topdown-row__zone";
        zone.textContent = td.zone || "";

        row.appendChild(tf);
        row.appendChild(bias);
        row.appendChild(zone);
        topdownEl.appendChild(row);
      });
      topdownWrap.hidden = false;
    }

    resetQ3Thread();
    if (q3Enabled) document.getElementById("res-q3-wrap").hidden = false;
  }

  // --------------------------------------------------------------
  // Q3: "Ask about this scan" — explains the result just rendered above,
  // nothing else. Off unless the admin has it switched on, so check once
  // up front and just hide the box entirely when it's off.
  // --------------------------------------------------------------
  let q3Enabled = false;

  function resetQ3Thread() {
    const thread = document.getElementById("q3-thread");
    thread.innerHTML = "";
    thread.hidden = true;
    const status = document.getElementById("q3-ask-status");
    status.hidden = true;
    status.className = "credits-status";
    const input = document.getElementById("q3-ask-input");
    if (input) input.value = "";
  }

  function addQ3Bubble(text, who) {
    const thread = document.getElementById("q3-thread");
    const bubble = document.createElement("div");
    bubble.className = "q3-bubble " + (who === "user" ? "q3-bubble--user" : "q3-bubble--ai");
    bubble.textContent = text;
    thread.appendChild(bubble);
    thread.hidden = false;
  }

  async function checkQ3Status() {
    try {
      const session = await Auth.getSession();
      if (!session) return;
      const r = await fetch("/api/q3/status", {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      const data = await r.json();
      q3Enabled = !!(r.ok && data.enabled);
    } catch {
      q3Enabled = false;
    }
  }

  function wireQ3Ask() {
    const form = document.getElementById("q3-ask-form");
    if (!form) return;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = document.getElementById("q3-ask-input");
      const btn = document.getElementById("q3-ask-btn");
      const status = document.getElementById("q3-ask-status");
      const question = input.value.trim();
      if (!question || !lastResultForCopy) return;

      addQ3Bubble(question, "user");
      input.value = "";
      btn.disabled = true;
      status.hidden = true;

      try {
        const session = await Auth.getSession();
        if (!session) return toLogin();
        const r = await fetch("/api/q3/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ question, analysis: lastResultForCopy.a })
        });
        const data = await r.json();
        if (!r.ok) {
          status.textContent = data.error || "Couldn't get an answer just now.";
          status.className = "credits-status credits-status--error";
          status.hidden = false;
        } else {
          addQ3Bubble(data.reply, "ai");
        }
      } catch {
        status.textContent = "Could not reach the server.";
        status.className = "credits-status credits-status--error";
        status.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });
  }

  checkQ3Status();
  wireQ3Ask();

  // Multi-target take profit: each TP level its own row with a per-level R
  // multiple, instead of squashing every target into one joined string.
  // Falls back to the plain target text when raw numbers aren't available.
  function renderTpList(entry, sl, targets) {
    const wrap = document.getElementById("res-tp-list");
    wrap.innerHTML = "";

    if (!targets || targets.length === 0) {
      wrap.textContent = "—";
      return;
    }

    const entryVal = entry && typeof entry.entry_raw === "number" ? entry.entry_raw : null;
    const slVal = sl && typeof sl.value_raw === "number" ? sl.value_raw : null;
    const risk = (entryVal !== null && slVal !== null) ? Math.abs(entryVal - slVal) : null;

    targets.forEach((t, i) => {
      const row = document.createElement("div");
      row.className = "tp-list__row";

      const labelEl = document.createElement("span");
      labelEl.className = "tp-list__label";
      labelEl.textContent = targets.length > 1 ? `TP${i + 1}` : "Target";

      const valueEl = document.createElement("span");
      valueEl.className = "tp-list__value";
      valueEl.textContent = t.target || "—";
      row.appendChild(labelEl);
      row.appendChild(valueEl);

      if (risk && risk > 0 && entryVal !== null && typeof t.target_raw === "number") {
        const ratio = Math.abs(t.target_raw - entryVal) / risk;
        if (isFinite(ratio) && ratio > 0) {
          const rEl = document.createElement("span");
          rEl.className = "tp-list__r";
          rEl.textContent = ratio.toFixed(1) + "R";
          row.appendChild(rEl);
        }
      }
      wrap.appendChild(row);
    });
  }

  // Risk:reward ratio — how many R the nearest target is worth relative to
  // the stop distance. Uses the same clean numeric fields (entry_raw,
  // value_raw, target_raw) the trade ladder already relies on, so this only
  // ever shows when we actually have real numbers, never a guess.
  function renderRiskReward(entry, sl, targets) {
    const stat = document.getElementById("res-rr-stat");
    const valueEl = document.getElementById("res-rr-value");

    const entryVal = entry && typeof entry.entry_raw === "number" ? entry.entry_raw : null;
    const slVal = sl && typeof sl.value_raw === "number" ? sl.value_raw : null;
    const targetVals = (targets || [])
      .map((t) => t.target_raw)
      .filter((v) => typeof v === "number");

    if (entryVal === null || slVal === null || targetVals.length === 0) {
      stat.hidden = true;
      return;
    }

    const risk = Math.abs(entryVal - slVal);
    if (risk === 0) {
      stat.hidden = true;
      return;
    }

    // Nearest target to entry is the one actually likely to be hit first —
    // that's the R:R worth showing, not the biggest/furthest one.
    const nearest = targetVals.reduce((closest, t) =>
      Math.abs(t - entryVal) < Math.abs(closest - entryVal) ? t : closest
    , targetVals[0]);
    const reward = Math.abs(nearest - entryVal);
    const ratio = reward / risk;

    if (!isFinite(ratio) || ratio <= 0) {
      stat.hidden = true;
      return;
    }

    valueEl.textContent = "1 : " + ratio.toFixed(1);
    stat.hidden = false;
  }

  // Breaks the confidence % down into the factors that moved it, straight
  // from the server's computeConfidence() reasoning — never invented here.
  function renderConfidenceBreakdown(breakdown) {
    const wrap = document.getElementById("res-confidence-why-wrap");
    const list = document.getElementById("res-confidence-why-list");
    if (!wrap || !list) return;

    if (!breakdown || breakdown.length === 0) {
      wrap.hidden = true;
      return;
    }

    list.innerHTML = "";
    breakdown.forEach((factor) => {
      const li = document.createElement("li");
      const sign = factor.delta > 0 ? "+" : "";
      li.className = "confidence-why__item " +
        (factor.delta > 0 ? "confidence-why__item--up" : factor.delta < 0 ? "confidence-why__item--down" : "");
      li.innerHTML = `<span>${escapeHtmlClient(factor.label)}</span><strong>${factor.delta === 0 ? "—" : sign + factor.delta}</strong>`;
      list.appendChild(li);
    });
    wrap.hidden = false;
  }

  function escapeHtmlClient(str) {
    const div = document.createElement("div");
    div.textContent = String(str == null ? "" : str);
    return div.innerHTML;
  }

  function buildEntryCard(entry) {
    const card = document.createElement("div");
    card.className = "entry-card";

    const head = document.createElement("div");
    head.className = "entry-card__head";

    const type = document.createElement("span");
    const isLong = (entry.type || "").toLowerCase() === "long";
    type.className = "entry-card__type " + (isLong ? "entry-card__type--long" : "entry-card__type--short");
    // Match the Buy/Sell wording used in the headline signal tag, instead of
    // the Long/Short wording FXSynapse's "side" maps to internally.
    type.textContent = isLong ? "BUY" : "SELL";

    const zone = document.createElement("span");
    zone.className = "entry-card__zone";
    zone.textContent = entry.entry_zone || "";

    head.appendChild(type);
    head.appendChild(zone);
    card.appendChild(head);

    // Kept deliberately short: just the signal and the price. The full
    // explanation used to run under here (trigger + rationale paragraphs) —
    // cut per King's call, since the stop loss / take profit / invalidation
    // cards below already carry the detail people actually act on.

    return card;
  }

  // ----------------------------------------------------------------
  // Trade ladder: a horizontal price line plotting stop, entry and
  // target(s) in their real proportions, so the risk and the reward
  // are something you can see, not just read as three separate numbers.
  // ----------------------------------------------------------------
  function buildTradeLadder(entry, sl, targets, side) {
    const wrap = document.getElementById("res-ladder-wrap");
    const track = document.getElementById("res-ladder-track");
    track.innerHTML = "";

    const entryVal = entry && typeof entry.entry_raw === "number" ? entry.entry_raw : null;
    const slVal = sl && typeof sl.value_raw === "number" ? sl.value_raw : null;
    const targetVals = targets
      .map((t) => t.target_raw)
      .filter((v) => typeof v === "number");

    if (entryVal === null || slVal === null) {
      wrap.hidden = true;
      return;
    }

    const isLong = side === "long";
    const values = [slVal, entryVal, ...targetVals];
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const pct = (v) => ((v - min) / span) * 100;

    // Risk zone: entry back to stop. Reward zone: entry out to the nearest
    // target, when there is one.
    const riskFrom = Math.min(pct(entryVal), pct(slVal));
    const riskTo = Math.max(pct(entryVal), pct(slVal));
    const riskFill = document.createElement("div");
    riskFill.className = "trade-ladder__fill trade-ladder__fill--risk";
    riskFill.style.left = riskFrom + "%";
    riskFill.style.width = (riskTo - riskFrom) + "%";
    track.appendChild(riskFill);

    if (targetVals.length > 0) {
      const nearest = isLong ? Math.min(...targetVals) : Math.max(...targetVals);
      const rewardFrom = Math.min(pct(entryVal), pct(nearest));
      const rewardTo = Math.max(pct(entryVal), pct(nearest));
      const rewardFill = document.createElement("div");
      rewardFill.className = "trade-ladder__fill trade-ladder__fill--reward";
      rewardFill.style.left = rewardFrom + "%";
      rewardFill.style.width = (rewardTo - rewardFrom) + "%";
      track.appendChild(rewardFill);
    }

    function addPoint(value, label, text, modifier) {
      const point = document.createElement("div");
      point.className = "trade-ladder__point trade-ladder__point--" + modifier;
      point.style.left = pct(value) + "%";
      const dot = document.createElement("span");
      dot.className = "trade-ladder__dot";
      const tag = document.createElement("span");
      tag.className = "trade-ladder__tag";
      tag.innerHTML = `<strong>${escapeHtmlClient(label)}</strong> ${escapeHtmlClient(text)}`;
      point.appendChild(dot);
      point.appendChild(tag);
      track.appendChild(point);
    }

    addPoint(slVal, "SL", sl.suggestion || fmtRaw(slVal), "sl");
    targetVals.forEach((v, i) => {
      addPoint(v, targets.length > 1 ? `TP${i + 1}` : "TP", targets[i].target || fmtRaw(v), "tp");
    });
    addPoint(entryVal, isLong ? "BUY" : "SELL", entry.entry_zone || fmtRaw(entryVal), "entry");

    wrap.hidden = false;
  }

  function fmtRaw(n) {
    return typeof n === "number" ? n.toLocaleString("en-US", { maximumFractionDigits: 5 }) : "—";
  }

  function biasClass(bias) {
    const b = (bias || "").toLowerCase();
    if (b.includes("bull")) return "bias-tag--bullish";
    if (b.includes("bear")) return "bias-tag--bearish";
    return "bias-tag--neutral";
  }

  // --------------------------------------------------------------
  // History. The server saves a row after every successful scan (see
  // runScan's /api/analyze call); this just reads them back.
  // --------------------------------------------------------------
  const historyEmpty = document.getElementById("history-empty");
  const historyNoMatch = document.getElementById("history-no-match");
  const historyList = document.getElementById("history-list");
  const historyPinsWrap = document.getElementById("history-pins");
  const historySearchWrap = document.getElementById("history-search-wrap");
  const historySearchInput = document.getElementById("history-search");
  let historyLoaded = false;
  let historyItems = [];

  // Pinned pairs: a pure per-device convenience (quick-filter chips), not
  // account data worth a migration/table for, so it lives in localStorage.
  // Vertex scans by uploading a chart image rather than picking a pair from
  // a list, so "favorite pairs" means pinning ones you re-scan often to the
  // top of History instead of a pair-picker.
  const PINS_KEY = "vertex_pinned_pairs";
  function getPinnedPairs() {
    try {
      const raw = localStorage.getItem(PINS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }
  function setPinnedPairs(arr) {
    try { localStorage.setItem(PINS_KEY, JSON.stringify(arr)); } catch { /* storage may be unavailable */ }
  }
  function togglePinnedPair(pair) {
    if (!pair) return;
    const pins = getPinnedPairs();
    const idx = pins.indexOf(pair);
    if (idx === -1) pins.push(pair); else pins.splice(idx, 1);
    setPinnedPairs(pins);
    renderPinChips();
    renderHistory(historySearchInput && historySearchInput.value.trim()
      ? historyItems.filter((item) => (item.pair || "").toLowerCase().includes(historySearchInput.value.trim().toLowerCase()))
      : historyItems);
  }

  function renderPinChips() {
    const pins = getPinnedPairs();
    historyPinsWrap.innerHTML = "";
    if (pins.length === 0) {
      historyPinsWrap.hidden = true;
      return;
    }
    historyPinsWrap.hidden = false;
    pins.forEach((pair) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "history-pin-chip";
      chip.textContent = "★ " + pair;
      chip.addEventListener("click", () => {
        if (historySearchInput) {
          historySearchInput.value = pair;
          historySearchInput.dispatchEvent(new Event("input"));
        }
      });
      historyPinsWrap.appendChild(chip);
    });
  }

  // Currency bias heatmap: derived purely from the user's own scan_history,
  // never live market data. For a 6-letter pair (EURUSD, XAUUSD, etc.) a
  // "Bullish" scan tallies toward the base currency and against the quote
  // currency, and vice-versa for "Bearish". Anything that doesn't look like
  // a plain base/quote pair (indices, crypto tickers of other lengths) is
  // skipped rather than guessed at.
  function renderCurrencyBias(items) {
    const wrap = document.getElementById("currency-bias-wrap");
    const listEl = document.getElementById("currency-bias-list");
    if (!wrap || !listEl) return;

    const tally = {}; // currency -> { bull, bear }
    items.forEach((item) => {
      const pair = (item.pair || "").toUpperCase().replace(/[^A-Z]/g, "");
      const bias = (item.bias || "").toLowerCase();
      if (pair.length !== 6 || (bias !== "bullish" && bias !== "bearish")) return;
      const base = pair.slice(0, 3);
      const quote = pair.slice(3, 6);
      if (!tally[base]) tally[base] = { bull: 0, bear: 0 };
      if (!tally[quote]) tally[quote] = { bull: 0, bear: 0 };
      if (bias === "bullish") {
        tally[base].bull += 1;
        tally[quote].bear += 1;
      } else {
        tally[base].bear += 1;
        tally[quote].bull += 1;
      }
    });

    const currencies = Object.keys(tally);
    if (currencies.length < 2) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;

    const rows = currencies
      .map((code) => {
        const t = tally[code];
        const total = t.bull + t.bear;
        const net = total > 0 ? (t.bull - t.bear) / total : 0;
        return { code, net, total };
      })
      .sort((a, b) => b.net - a.net);

    listEl.innerHTML = "";
    rows.forEach((row) => {
      const pct = Math.round(((row.net + 1) / 2) * 100); // -1..1 -> 0..100
      const strong = row.net > 0.15;
      const weak = row.net < -0.15;
      const line = document.createElement("div");
      line.className = "currency-bias-row";
      line.innerHTML = `
        <span class="currency-bias-row__code"></span>
        <span class="currency-bias-row__bar"><span class="currency-bias-row__fill" style="width:${pct}%"></span></span>
        <span class="currency-bias-row__label"></span>
      `;
      line.querySelector(".currency-bias-row__code").textContent = row.code;
      const fillEl = line.querySelector(".currency-bias-row__fill");
      fillEl.style.background = strong ? "var(--bull)" : weak ? "var(--bear)" : "var(--text-faint)";
      line.querySelector(".currency-bias-row__label").textContent = strong ? "Strong" : weak ? "Weak" : "Mixed";
      listEl.appendChild(line);
    });
  }

  async function loadHistory() {
    if (historyLoaded) return;
    try {
      const session = await Auth.getSession();
      if (!session) return;
      const res = await fetch("/api/history", {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      if (!res.ok) return;
      const data = await res.json();
      historyItems = Array.isArray(data.items) ? data.items : [];
      renderPinChips();
      renderHistory(historyItems);
      renderCurrencyBias(historyItems);
      historyLoaded = true;
    } catch {
      // History is a nice-to-have; a failed fetch just leaves the empty state.
    }
  }

  // --- Watcher ------------------------------------------------------------
  // Renders /api/watch/feed. Every row here is a diff between two real reads,
  // so there is no generated commentary to take on faith: you can see the
  // before and after numbers in the detail line.
  const watchDot = document.getElementById("watch-dot");
  const watchState = document.getElementById("watch-state");
  const watchMeta = document.getElementById("watch-meta");
  const watchSymbolsEl = document.getElementById("watch-symbols");
  const watchFeed = document.getElementById("watch-feed");
  const watchEmpty = document.getElementById("watch-empty");
  const watchRefreshBtn = document.getElementById("watch-refresh");
  // watchPoll / watchBusy are declared near the top of this scope; see the
  // comment there for why they cannot live down here.

  function watchAgo(iso) {
    const t = Date.parse(iso || "");
    if (!Number.isFinite(t)) return "never";
    const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.round(hrs / 24)}d ago`;
  }

  function renderWatchSymbols(rows) {
    if (!watchSymbolsEl) return;
    if (!rows || !rows.length) {
      watchSymbolsEl.hidden = true;
      watchSymbolsEl.innerHTML = "";
      return;
    }
    watchSymbolsEl.hidden = false;
    watchSymbolsEl.innerHTML = rows.map((row) => {
      const bias = (row.bias || "Unclear").toLowerCase();
      const tone = bias === "bullish" ? "bull" : bias === "bearish" ? "bear" : "flat";
      const bits = [];
      if (row.hasPlan && Number.isFinite(row.entry)) bits.push(`entry ${row.entry}`);
      if (Number.isFinite(row.confidence)) bits.push(`${row.confidence}%`);
      return `
        <div class="watch-chip" data-tone="${tone}">
          <span class="watch-chip__sym">${escapeHtmlClient(row.key)}</span>
          <span class="watch-chip__bias">${escapeHtmlClient(bias)}</span>
          <span class="watch-chip__meta">${escapeHtmlClient(bits.join(" · ") || row.structure || "—")}</span>
          <span class="watch-chip__time">${escapeHtmlClient(watchAgo(row.at))}</span>
        </div>`;
    }).join("");
  }

  function renderWatchFeed(data) {
    const alerts = Array.isArray(data.alerts) ? data.alerts : [];
    if (watchEmpty) watchEmpty.hidden = alerts.length > 0;
    if (watchFeed) {
      watchFeed.hidden = alerts.length === 0;
      watchFeed.innerHTML = alerts.map((a) => `
        <li class="watch-item" data-severity="${escapeHtmlClient(a.severity || "low")}">
          <div class="watch-item__top">
            <span class="watch-item__sym">${escapeHtmlClient(a.symbol || "—")} · ${escapeHtmlClient(a.timeframe || "—")}</span>
            <span class="watch-item__time">${escapeHtmlClient(watchAgo(a.at))}</span>
          </div>
          <p class="watch-item__title">${escapeHtmlClient(a.title || "Change detected")}</p>
          <p class="watch-item__detail">${escapeHtmlClient(a.detail || "")}</p>
        </li>`).join("");
    }
  }

  function renderWatchStatus(data) {
    if (!watchDot || !watchState || !watchMeta) return;
    let state = "idle";
    let label = "Watcher is starting up";
    if (!data.enabled) {
      state = "off";
      label = "Watcher is switched off";
    } else if (!data.marketOpen) {
      state = "closed";
      label = "Market closed — nothing to re-read";
    } else if (data.lastTickAt) {
      state = "live";
      label = `Watching ${data.watching || 0} read${(data.watching || 0) === 1 ? "" : "s"}, last pass ${watchAgo(data.lastTickAt)}`;
    } else {
      state = "live";
      label = "Watching — first pass on the way";
    }
    watchDot.dataset.state = state;
    watchState.textContent = label;

    const meta = [];
    if (data.intervalMinutes) meta.push(`every ${data.intervalMinutes} min`);
    if (Array.isArray(data.timeframes) && data.timeframes.length) meta.push(data.timeframes.join("/"));
    if (Number.isFinite(data.callsToday)) meta.push(`${data.callsToday} of ${data.maxCallsPerDay || "—"} reads used today`);
    meta.push("no credits spent");
    if (data.lastError) meta.push("last error: " + data.lastError);
    watchMeta.textContent = meta.join(" · ");
  }

  async function loadWatch() {
    if (watchBusy) return;
    watchBusy = true;
    try {
      const session = await Auth.getSession();
      if (!session) {
        if (watchDot) watchDot.dataset.state = "off";
        if (watchState) watchState.textContent = "Sign in to run the watcher";
        return;
      }
      const res = await fetch("/api/watch/feed?full=1", {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      if (!res.ok) {
        if (watchState) watchState.textContent = "Could not reach the watcher";
        if (watchDot) watchDot.dataset.state = "off";
        return;
      }
      const data = await res.json();
      renderWatchStatus(data);
      renderWatchSymbols(data.symbolsState);
      renderWatchFeed(data);
    } catch {
      if (watchDot) watchDot.dataset.state = "off";
      if (watchState) watchState.textContent = "Could not reach the watcher";
    } finally {
      watchBusy = false;
    }
  }

  function startWatchPolling() {
    if (watchPoll) return;
    watchPoll = setInterval(() => {
      if (!views.watch || views.watch.hidden) { stopWatchPolling(); return; }
      loadWatch();
    }, 60 * 1000);
  }
  function stopWatchPolling() {
    if (watchPoll) clearInterval(watchPoll);
    watchPoll = null;
  }
  if (watchRefreshBtn) {
    watchRefreshBtn.addEventListener("click", () => {
      watchRefreshBtn.classList.add("is-busy");
      loadWatch().finally(() => watchRefreshBtn.classList.remove("is-busy"));
    });
  }

  const historyBiasFilter = document.getElementById("history-bias-filter");
  const historyStarredFilter = document.getElementById("history-starred-filter");
  function applyHistoryFilters() {
    const q = historySearchInput ? historySearchInput.value.trim().toLowerCase() : "";
    const bias = historyBiasFilter ? historyBiasFilter.value : "";
    const starredOnly = historyStarredFilter ? historyStarredFilter.checked : false;
    let filtered = historyItems;
    if (q) filtered = filtered.filter((item) => (item.pair || "").toLowerCase().includes(q));
    if (bias) filtered = filtered.filter((item) => (item.bias || "").toLowerCase().includes(bias));
    if (starredOnly) filtered = filtered.filter((item) => item.starred);
    renderHistory(filtered, { isFilter: true });
  }
  if (historySearchInput) historySearchInput.addEventListener("input", applyHistoryFilters);
  if (historyBiasFilter) historyBiasFilter.addEventListener("change", applyHistoryFilters);
  if (historyStarredFilter) historyStarredFilter.addEventListener("change", applyHistoryFilters);

  const historyExportBtn = document.getElementById("history-export-btn");
  if (historyExportBtn) {
    historyExportBtn.addEventListener("click", () => {
      downloadCsv(
        historyItems,
        ["pair", "timeframe", "bias", "signal", "starred", "created_at"],
        "vertex-scan-history.csv"
      );
    });
  }

  function renderHistory(items, opts) {
    const isFilter = !!(opts && opts.isFilter);
    historyList.innerHTML = "";

    // The search box only makes sense once there's something to search —
    // hide it on a genuinely empty history rather than show it for nothing.
    historySearchWrap.hidden = historyItems.length === 0;
    const exportBtn = document.getElementById("history-export-btn");
    if (exportBtn) exportBtn.hidden = historyItems.length === 0;

    if (historyItems.length === 0) {
      historyEmpty.hidden = false;
      historyNoMatch.hidden = true;
      historyList.hidden = true;
      return;
    }
    historyEmpty.hidden = true;

    if (items.length === 0) {
      historyNoMatch.hidden = !isFilter;
      historyList.hidden = true;
      return;
    }
    historyNoMatch.hidden = true;
    historyList.hidden = false;

    items.forEach((item) => {
      const row = document.createElement("div");
      row.className = "history-item";

      const main = document.createElement("div");
      main.className = "history-item__main";

      const pair = document.createElement("span");
      pair.className = "history-item__pair";
      pair.textContent = item.pair || "Chart scan";
      main.appendChild(pair);

      if (item.timeframe) {
        const tf = document.createElement("span");
        tf.className = "history-item__tf";
        tf.textContent = TF_LABELS[item.timeframe] || item.timeframe;
        main.appendChild(tf);
      }

      const date = document.createElement("span");
      date.className = "history-item__date";
      try {
        date.textContent = relativeTime(item.created_at);
        date.title = new Date(item.created_at).toLocaleString();
      } catch {
        date.textContent = "";
      }
      main.appendChild(date);

      if (item.pair) {
        const pinBtn = document.createElement("button");
        pinBtn.type = "button";
        pinBtn.className = "history-pin-btn";
        const isPinned = getPinnedPairs().includes(item.pair);
        pinBtn.classList.toggle("is-pinned", isPinned);
        pinBtn.setAttribute("aria-label", isPinned ? "Unpin " + item.pair : "Pin " + item.pair);
        pinBtn.textContent = "★";
        pinBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          togglePinnedPair(item.pair);
        });
        main.appendChild(pinBtn);

        const rescanBtn = document.createElement("button");
        rescanBtn.type = "button";
        rescanBtn.className = "history-pin-btn";
        rescanBtn.setAttribute("aria-label", "Scan " + item.pair + " again");
        rescanBtn.textContent = "↻";
        rescanBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          symbolInput.value = item.pair;
          syncQuickpickActive();
          if (item.timeframe) {
            const radio = document.querySelector(`input[name="tf"][value="${item.timeframe}"]`);
            if (radio) {
              radio.checked = true;
              timeframeSelect.value = item.timeframe;
            }
          }
          updateScanBtnState();
          location.hash = "";
          setTimeout(() => symbolInput.focus(), 150);
        });
        main.appendChild(rescanBtn);
      }

      if (item.id) {
        const starBtn = document.createElement("button");
        starBtn.type = "button";
        starBtn.className = "history-pin-btn";
        starBtn.classList.toggle("is-pinned", !!item.starred);
        starBtn.setAttribute("aria-label", item.starred ? "Unstar this scan" : "Star this scan");
        starBtn.textContent = item.starred ? "★" : "☆";
        starBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          const next = !item.starred;
          starBtn.disabled = true;
          try {
            const session = await Auth.getSession();
            if (!session) return;
            await fetch(`/api/history/${item.id}/star`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
              body: JSON.stringify({ starred: next })
            });
            item.starred = next;
            starBtn.classList.toggle("is-pinned", next);
            starBtn.textContent = next ? "★" : "☆";
            starBtn.setAttribute("aria-label", next ? "Unstar this scan" : "Star this scan");
          } catch { /* ignore */ } finally {
            starBtn.disabled = false;
          }
        });
        main.appendChild(starBtn);
      }

      const right = document.createElement("div");
      right.className = "history-item__right";

      if (item.signal === "buy" || item.signal === "sell") {
        const sig = document.createElement("span");
        sig.className = "signal-tag " + (item.signal === "buy" ? "signal-tag--buy" : "signal-tag--sell");
        sig.textContent = item.signal === "buy" ? "Buy" : "Sell";
        right.appendChild(sig);
      }

      const bias = document.createElement("span");
      bias.className = "bias-tag " + biasClass(item.bias);
      bias.textContent = item.bias || "Neutral";
      right.appendChild(bias);

      if (item.id) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "history-pin-btn";
        delBtn.setAttribute("aria-label", "Delete this scan");
        delBtn.textContent = "✕";
        delBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          try {
            const session = await Auth.getSession();
            if (!session) return;
            await fetch(`/api/history/${item.id}`, {
              method: "DELETE",
              headers: { Authorization: `Bearer ${session.access_token}` }
            });
            historyItems = historyItems.filter((h) => h.id !== item.id);
            renderPinChips();
            renderHistory(historyItems);
            renderCurrencyBias(historyItems);
          } catch { /* ignore */ }
        });
        right.appendChild(delBtn);
      }

      row.appendChild(main);
      row.appendChild(right);
      historyList.appendChild(row);
    });
  }

  // --------------------------------------------------------------
  // Credits: balance display, buying a bundle, and the Binance Pay panel
  // that polls until the server's background job detects the payment.
  // --------------------------------------------------------------
  const creditPillText = document.getElementById("credit-pill-text");
  const creditBalanceValue = document.getElementById("credit-balance-value");
  const freeScansValue = document.getElementById("free-scans-value");
  const creditsStatus = document.getElementById("credits-status");
  const bundleGrid = document.getElementById("bundle-grid");
  const payPanel = document.getElementById("pay-panel");
  const payAmount = document.getElementById("pay-amount");
  const payBinanceId = document.getElementById("pay-binance-id");
  const payCopyBtn = document.getElementById("pay-copy-btn");
  const payPaypal = document.getElementById("pay-paypal");
  const payPaypalLink = document.getElementById("pay-paypal-link");
  const payPaypalSent = document.getElementById("pay-paypal-sent");
  const payPaypalStatus = document.getElementById("pay-paypal-status");
  let activePaypalOrder = null;
  const payCancelBtn = document.getElementById("pay-cancel-btn");
  const payWaiting = document.getElementById("pay-waiting");
  const payWaitingText = document.getElementById("pay-waiting-text");
  const payDone = document.getElementById("pay-done");

  const PAYPAL_HANDLE = (window.APP_CONFIG && window.APP_CONFIG.paypalHandle) || "";
  const PAYPAL_CHECKOUT = (window.APP_CONFIG && window.APP_CONFIG.paypalCheckout) || {};
  const PEACH_ENABLED = Boolean(window.APP_CONFIG && window.APP_CONFIG.peachEnabled);
  const BANK_TRANSFER_READY = Boolean(window.APP_CONFIG && window.APP_CONFIG.bankTransferReady);
  const PAYPAL_BUNDLES = {
    quick: { amount: 4.99, zar: 99, label: "Taster · 10 scans" },
    starter: { amount: 8.99, zar: 179, label: "Starter · 20 scans" }
  };
  // Branded checkout links are preferred. If there are none and bank details
  // are not configured either, PayPal.Me is the last working route: it needs
  // only the public handle, so buyers are not left with a dead Buy button.
  function paypalCheckoutFor(bundle) {
    const branded = PAYPAL_CHECKOUT[bundle] || "";
    if (branded) return branded;
    const info = PAYPAL_BUNDLES[bundle];
    if (!PAYPAL_HANDLE || !info) return "";
    return `https://paypal.me/${encodeURIComponent(PAYPAL_HANDLE)}/${info.amount.toFixed(2)}`;
  }
  const paypalPanel = document.getElementById("paypal-panel");
  const paypalPanelAmount = document.getElementById("paypal-panel-amount");
  const paypalPanelHandle = document.getElementById("paypal-panel-handle");
  const paypalPanelEmail = document.getElementById("paypal-panel-email");
  const paypalPanelLink = document.getElementById("paypal-panel-link");
  const paypalPanelPaid = document.getElementById("paypal-panel-paid");
  const paypalPanelCancel = document.getElementById("paypal-panel-cancel");
  const paypalPanelStatus = document.getElementById("paypal-panel-status");
  const bankPanel = document.getElementById("bank-panel");
  const bankPanelAmount = document.getElementById("bank-panel-amount");
  const bankPanelHint = document.getElementById("bank-panel-hint");
  const bankRequestBtn = document.getElementById("bank-request-btn");
  const bankPaidBtn = document.getElementById("bank-paid-btn");
  const bankCancelBtn = document.getElementById("bank-cancel-btn");
  const bankPanelStatus = document.getElementById("bank-panel-status");
  const bankDetails = document.getElementById("bank-details");
  const bankDetailBank = document.getElementById("bank-detail-bank");
  const bankDetailName = document.getElementById("bank-detail-name");
  const bankDetailNumber = document.getElementById("bank-detail-number");
  const bankDetailBranch = document.getElementById("bank-detail-branch");
  const bankDetailReference = document.getElementById("bank-detail-reference");
  const bankCopyBtn = document.getElementById("bank-copy-btn");
  let bankDetailsData = null;

  // Prefer branded checkout. If that is not configured, PayPal.Me remains a
  // real payment route when bank details are also missing; otherwise the Buy
  // button would have nowhere to go.
  document.querySelectorAll(".bundle-card__paypal").forEach((btn) => {
    const bundle = btn.dataset.paypalBundle;
    btn.hidden = !(bundle && (PAYPAL_CHECKOUT[bundle] || (!BANK_TRANSFER_READY && paypalCheckoutFor(bundle))));
  });

  let currentBalance = null;
  let orderPollTimer = null;
  let activeOrderId = null;

  function setCreditPill(balance, freeRemaining, unlimited) {
    if (!creditPillText) return;
    if (unlimited) {
      creditPillText.textContent = "Unlimited (owner)";
      return;
    }
    if (balance === null) {
      creditPillText.textContent = "— credits";
    } else if (balance === 0 && freeRemaining > 0) {
      creditPillText.textContent = `${freeRemaining} free scan${freeRemaining === 1 ? "" : "s"} today`;
    } else if (balance === 0) {
      creditPillText.textContent = "0 credits — buy more";
    } else {
      creditPillText.textContent = `${balance} credit${balance === 1 ? "" : "s"}`;
    }
  }

  async function refreshBalance() {
    try {
      const session = await Auth.getSession();
      if (!session) return;
      const res = await fetch("/api/credits/balance", {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      if (!res.ok) return;
      const data = await res.json();
      currentBalance = typeof data.balance === "number" ? data.balance : null;
      const freeRemaining = typeof data.freeRemaining === "number" ? data.freeRemaining : null;
      const unlimited = data.unlimited === true;
      setCreditPill(currentBalance, freeRemaining, unlimited);
      if (creditBalanceValue) {
        creditBalanceValue.textContent = unlimited ? "Unlimited" : currentBalance === null ? "—" : String(currentBalance);
      }
      if (freeScansValue) {
        freeScansValue.textContent = unlimited ? "Unlimited" : freeRemaining === null ? "—" : `${freeRemaining} / 2`;
      }
      const limitText = document.getElementById("scan-limit-text");
      if (limitText) {
        if (unlimited) limitText.textContent = "Unlimited scans (owner)";
        else if (freeRemaining === 0 && currentBalance === 0) limitText.textContent = "No scans left";
        else if (freeRemaining > 0) limitText.textContent = `${freeRemaining} free scan${freeRemaining === 1 ? "" : "s"} left today`;
        else if (currentBalance > 0) limitText.textContent = `${currentBalance} credit${currentBalance === 1 ? "" : "s"} left`;
        else limitText.textContent = "2 free scans daily";
      }
      const lowBalanceNudge = document.getElementById("low-balance-nudge");
      if (lowBalanceNudge) {
        lowBalanceNudge.hidden = unlimited || !(currentBalance === 0 && freeRemaining === 0);
      }
    } catch {
      // Best-effort — leave whatever was last shown.
    }
  }

  function showScanPaywall() {
    const el = document.getElementById("low-balance-nudge");
    if (!el) return;
    const limitText = document.getElementById("scan-limit-text");
    if (limitText) limitText.textContent = "No scans left";
    setCreditPill(0, 0, false);
    el.hidden = false;
    el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  const scanPaywallDismiss = document.getElementById("scan-paywall-dismiss");
  if (scanPaywallDismiss) {
    scanPaywallDismiss.addEventListener("click", () => {
      const el = document.getElementById("low-balance-nudge");
      if (el) el.hidden = true;
    });
  }
  const scanPaywallBuy = document.getElementById("scan-paywall-buy");
  if (scanPaywallBuy) {
    scanPaywallBuy.addEventListener("click", () => {
      const el = document.getElementById("low-balance-nudge");
      if (el) el.hidden = true;
    });
  }

  // Balance shows up as soon as the page is ready to scan, not just when
  // the Credits tab is opened, so the sidebar pill is accurate right away.
  if (Auth.ready) {
    Auth.getSession().then((session) => {
      if (session) { refreshBalance(); claimStoredReferral(session); }
    });
  }

  // If the person arrived via someone's referral link, signup.html/landing
  // stashed the code in localStorage (claiming needs a session, which
  // didn't exist on those pages yet). Claim it once here, then forget it.
  async function claimStoredReferral(session) {
    let code = null;
    try { code = localStorage.getItem("vertex_ref"); } catch (_) { return; }
    if (!code) return;
    try {
      const res = await fetch("/api/referral/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ code })
      });
      const data = await res.json().catch(() => ({}));
      try { localStorage.removeItem("vertex_ref"); } catch (_) {}
      if (res.ok && data.claimed) refreshBalance();
    } catch (_) {
      // Best-effort — not worth bothering the person about.
    }
  }

  let globalToastTimer = null;
  function showGlobalToast(msg) {
    const el = document.getElementById("global-toast");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    if (globalToastTimer) clearTimeout(globalToastTimer);
    globalToastTimer = setTimeout(() => { el.hidden = true; }, 5000);
  }

  function showCreditsStatus(msg, isError) {
    if (!creditsStatus) return;
    creditsStatus.textContent = msg;
    creditsStatus.hidden = !msg;
    creditsStatus.classList.toggle("credits-status--error", Boolean(isError));
  }

  // Card checkout is hosted by Yoco: one static payment link per bundle,
  // created in the Yoco dashboard. The links arrive through /config.js, so the
  // URLs never live in this file. If a link hasn't been created yet the button
  // says so and points at PayPal / bank transfer instead of opening a dead page.
  const CHECKOUT_LINKS = (window.APP_CONFIG && window.APP_CONFIG.yoco) || {};

  async function openPeachCheckout(bundle) {
    const session = await Auth.getSession();
    if (!session) return toLogin();
    showCreditsStatus("Opening the secure card checkout…", false);
    try {
      const res = await fetch("/api/credits/peach-link", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ bundle })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) throw new Error(data.error || "Could not open the card checkout.");
      // Same-tab redirect: mobile Safari blocks pop-ups opened after an await.
      window.location.href = data.url;
    } catch (err) {
      showCreditsStatus(err.message || "Card checkout isn't available — use bank transfer below.", true);
    }
  }

  async function openPaypalPanel(bundle) {
    const info = PAYPAL_BUNDLES[bundle];
    const checkout = paypalCheckoutFor(bundle);
    if (!info || !paypalPanel) return;
    if (!checkout) {
      openBankPanel(bundle);
      return;
    }
    const session = await Auth.getSession();
    if (!session) {
      showCreditsStatus("Please log in first.", true);
      return;
    }
    const amount = info.amount.toFixed(2);
    paypalPanel.dataset.bundle = bundle;
    paypalPanel.dataset.amount = amount;
    paypalPanelAmount.textContent = `$${amount}`;
    paypalPanelHandle.textContent = "the Vertex checkout";
    paypalPanelEmail.textContent = session.user?.email || "your Vertex email";
    paypalPanelLink.href = checkout;
    paypalPanelStatus.hidden = true;
    paypalPanelStatus.textContent = "";
    paypalPanelStatus.classList.remove("credits-status--error");
    paypalPanelPaid.disabled = false;
    paypalPanelPaid.textContent = "I've paid";
    paypalPanel.hidden = false;
    paypalPanel.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  if (paypalPanelCancel) {
    paypalPanelCancel.addEventListener("click", () => {
      paypalPanel.hidden = true;
    });
  }

  async function openBankPanel(bundle) {
    const info = PAYPAL_BUNDLES[bundle];
    if (!info || !bankPanel) return;
    bankPanel.dataset.bundle = bundle;
    bankPanel.dataset.amount = info.amount.toFixed(2);
    bankPanel.dataset.zar = String(info.zar);
    bankPanelAmount.textContent = `R${info.zar}`;
    bankPanelStatus.hidden = true;
    bankPanelStatus.textContent = "";
    bankPanelStatus.classList.remove("credits-status--error");
    bankRequestBtn.disabled = false;
    bankPaidBtn.disabled = false;
    bankRequestBtn.textContent = "Request bank details";
    bankPaidBtn.textContent = "I've paid";
    bankRequestBtn.hidden = false;
    bankDetailsData = null;
    if (bankDetails) bankDetails.hidden = true;
    if (bankPanelHint) bankPanelHint.textContent = "Request the bank details, pay in rand, then tap I've paid.";
    bankPanel.hidden = false;
    bankPanel.scrollIntoView({ behavior: "smooth", block: "center" });

    // The owner's bank details live behind login, not in the public config.
    // If they are set on the server, show them here and hide the request
    // button. If not, the old request-a-ticket flow stays.
    try {
      const session = await Auth.getSession();
      if (!session) return;
      const res = await fetch("/api/credits/bank-details", {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (!data || !data.configured) return;
      bankDetailsData = data;
      const zar = Number(data.zar && data.zar[bundle]);
      if (zar > 0) {
        bankPanel.dataset.zar = String(zar);
        bankPanelAmount.textContent = `R${zar}`;
      }
      if (bankDetailBank) bankDetailBank.textContent = data.bankName;
      if (bankDetailName) bankDetailName.textContent = data.accountName;
      if (bankDetailNumber) bankDetailNumber.textContent = data.accountNumber;
      if (bankDetailBranch) bankDetailBranch.textContent = data.branchCode;
      if (bankDetailReference) bankDetailReference.textContent = session.user?.email || data.referenceHint;
      if (bankDetails) bankDetails.hidden = false;
      bankRequestBtn.hidden = true;
      if (bankPanelHint) {
        bankPanelHint.textContent = zar > 0
          ? `Rand price for the $${info.amount.toFixed(2)} pack. Pay into the account below, then tap I've paid.`
          : "Pay the amount above into this account, then tap I've paid. The owner checks the bank and adds your credits.";
      }
    } catch {
      // Leave the request button in place; the ticket path still works.
    }
  }

  async function sendBankTicket(kind) {
    const amount = Number(bankPanel.dataset.amount);
    const bundle = bankPanel.dataset.bundle || "bundle";
    const zar = Number(bankPanel.dataset.zar);
    const label = PAYPAL_BUNDLES[bundle]?.label || bundle;
    const session = await Auth.getSession();
    if (!session) {
      bankPanelStatus.hidden = false;
      bankPanelStatus.textContent = "Please log in first.";
      bankPanelStatus.classList.add("credits-status--error");
      return;
    }
    const btn = kind === "request" ? bankRequestBtn : bankPaidBtn;
    btn.disabled = true;
    btn.textContent = "Sending…";
    bankPanelStatus.hidden = true;
    try {
      if (kind === "paid") {
        const res = await fetch("/api/credits/bank-claim", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            bundle,
            amount,
            idempotencyKey: getPaymentClaimKey("bank", bundle),
            note: `Bank transfer ${label} · ${zar > 0 ? "R" + zar : "$" + amount.toFixed(2)}`
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || "Could not send that just now.");
        bankPanelStatus.hidden = false;
        bankPanelStatus.textContent = data.message || "Claim sent. The owner will check the bank and add your credits.";
        bankPanelStatus.classList.remove("credits-status--error");
        clearPaymentClaimKey("bank", bundle);
        btn.textContent = "Claim sent";
        return;
      }

      const message = `BANK TRANSFER REQUEST\nBundle: ${label}\nAmount: ${zar > 0 ? "R" + zar : "$" + amount.toFixed(2)}\nPlease send the bank details.`;
      const res = await fetch("/api/support", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ message })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Could not send that just now.");
      bankPanelStatus.hidden = false;
      bankPanelStatus.textContent = "Request sent. Check Help for the bank details.";
      bankPanelStatus.classList.remove("credits-status--error");
      btn.textContent = "Request sent";
    } catch (err) {
      bankPanelStatus.hidden = false;
      bankPanelStatus.textContent = err.message || "Could not send that just now.";
      bankPanelStatus.classList.add("credits-status--error");
      btn.disabled = false;
      btn.textContent = kind === "request" ? "Request bank details" : "I've paid";
    }
  }

  if (bankCopyBtn) {
    bankCopyBtn.addEventListener("click", async () => {
      if (!bankDetailsData) return;
      const reference = bankDetailReference ? bankDetailReference.textContent : "";
      const amount = bankPanelAmount.textContent;
      const text = [
        `Bank: ${bankDetailsData.bankName}`,
        `Account name: ${bankDetailsData.accountName}`,
        `Account number: ${bankDetailsData.accountNumber}`,
        `Branch code: ${bankDetailsData.branchCode}`,
        `Amount: ${amount}`,
        `Reference: ${reference}`
      ].join("\n");
      try {
        await navigator.clipboard.writeText(text);
        bankCopyBtn.textContent = "Copied";
        setTimeout(() => { bankCopyBtn.textContent = "Copy details"; }, 1800);
      } catch {
        bankCopyBtn.textContent = "Select the details above";
      }
    });
  }

  if (bankRequestBtn) bankRequestBtn.addEventListener("click", () => sendBankTicket("request"));
  if (bankPaidBtn) bankPaidBtn.addEventListener("click", () => sendBankTicket("paid"));
  if (bankCancelBtn) bankCancelBtn.addEventListener("click", () => { bankPanel.hidden = true; });

  if (paypalPanelPaid) {
    paypalPanelPaid.addEventListener("click", async () => {
      const amount = Number(paypalPanel.dataset.amount);
      const bundle = paypalPanel.dataset.bundle || "bundle";
      const session = await Auth.getSession();
      if (!session) {
        paypalPanelStatus.hidden = false;
        paypalPanelStatus.textContent = "Please log in first.";
        paypalPanelStatus.classList.add("credits-status--error");
        return;
      }
      paypalPanelPaid.disabled = true;
      paypalPanelPaid.textContent = "Sending…";
      paypalPanelStatus.hidden = true;
      try {
        const res = await fetch("/api/credits/paypal-claim", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            amount,
            bundle,
            idempotencyKey: getPaymentClaimKey("paypal", bundle),
            note: `PayPal ${PAYPAL_BUNDLES[bundle]?.label || bundle} · $${amount.toFixed(2)}`
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || "Could not send that just now.");
        paypalPanelStatus.hidden = false;
        paypalPanelStatus.textContent = data.message || "Owner has been told. Credits are added after the payment is checked.";
        paypalPanelStatus.classList.remove("credits-status--error");
        clearPaymentClaimKey("paypal", bundle);
        paypalPanelPaid.textContent = "Claim sent";
      } catch (err) {
        paypalPanelStatus.hidden = false;
        paypalPanelStatus.textContent = err.message || "Could not send that just now.";
        paypalPanelStatus.classList.add("credits-status--error");
        paypalPanelPaid.disabled = false;
        paypalPanelPaid.textContent = "I've paid";
      }
    });
  }

  if (bundleGrid) {
    bundleGrid.addEventListener("click", (e) => {
      const paypalBtn = e.target.closest(".bundle-card__paypal");
      if (paypalBtn) {
        openPaypalPanel(paypalBtn.dataset.paypalBundle);
        return;
      }
      const bankBtn = e.target.closest(".bundle-card__bank");
      if (bankBtn) {
        openBankPanel(bankBtn.dataset.bankBundle);
        return;
      }
      const btn = e.target.closest(".bundle-card__btn");
      if (!btn) return;
      const bundle = btn.dataset.bundle;
      if (PEACH_ENABLED) {
        // Card / Capitec Pay through Peach. The webhook credits automatically.
        openPeachCheckout(bundle);
        return;
      }
      const link = CHECKOUT_LINKS[bundle];
      if (!link) {
        // No card link. Use a branded PayPal checkout if one exists, then bank
        // transfer if its details are configured, then PayPal.Me. Only when
        // none of those exist do we explain that checkout is not set up yet.
        if (PAYPAL_CHECKOUT[bundle]) openPaypalPanel(bundle);
        else if (BANK_TRANSFER_READY) openBankPanel(bundle);
        else if (paypalCheckoutFor(bundle)) openPaypalPanel(bundle);
        else showCreditsStatus("Checkout isn't configured yet. Please contact support and we'll send a payment link.", true);
        return;
      }
      window.open(link, "_blank", "noopener");
      showCreditsStatus(
        "Card checkout opened in a new tab. Keep the receipt, then message support with your Vertex email — card payments are credited by hand, usually the same day.",
        false
      );
      startBalanceWatch();
    });
  }

  // "Name your price" — PayPal.Me accepts a custom amount in the URL, so this
  // needs no backend at all. (The legacy one-off checkout flow is gone.)
  // Credits are added by hand when the payment shows up, exactly like the other
  // PayPal and bank-transfer claims.
  const customAmountInput = document.getElementById("custom-amount-input");
  const customAmountBtn = document.getElementById("custom-amount-btn");
  const customAmountHint = document.getElementById("custom-amount-hint");

  if (customAmountBtn) {
    customAmountBtn.addEventListener("click", async () => {
      const amount = Number(customAmountInput?.value);
      if (!Number.isFinite(amount) || amount < 5) {
        if (customAmountHint) customAmountHint.textContent = "Enter at least $5.";
        return;
      }
      const handle = (window.APP_CONFIG && window.APP_CONFIG.paypalHandle) || "";
      if (!handle) {
        if (customAmountHint) customAmountHint.textContent = "PayPal isn't set up right now — use bank transfer below.";
        return;
      }

      const scans = Math.max(1, Math.round(amount / 0.5));
      window.open(`https://paypal.me/${encodeURIComponent(handle)}/${encodeURIComponent(amount)}`, "_blank", "noopener");
      showCreditsStatus(
        `PayPal opened for $${amount.toFixed(2)} — about ${scans} scans at $0.50 each. Put your Vertex email in the PayPal note, then tap “I've paid” so it gets credited.`,
        false
      );
    });
  }

  function startNewsClock() {
    if (!newsClock || newsClockTimer) return;
    const tick = () => { newsClock.textContent = new Date().toLocaleTimeString(); };
    tick();
    newsClockTimer = setInterval(tick, 1000);
  }

  function showNewsStatus(msg, isError) {
    if (!newsStatus) return;
    newsStatus.textContent = msg;
    newsStatus.hidden = !msg;
    newsStatus.classList.toggle("credits-status--error", Boolean(isError));
  }

  // Shows the scan's confidence read in two places at once: the small ring
  // badge up by the pair name, and the bigger animated bar down in the
  // trade stats. Both start at 0 and fill in on a frame delay so the CSS
  // transition actually plays instead of snapping straight to the value.
  function renderConfidence(pct) {
    const badge = document.getElementById("res-confidence-badge");
    const ring = document.getElementById("res-confidence-ring");
    const pctLabel = document.getElementById("res-confidence-pct");
    const stat = document.getElementById("res-confidence-stat");
    const value2 = document.getElementById("res-confidence-value2");
    const fill = document.getElementById("res-confidence-fill");
    const lowNote = document.getElementById("res-low-confidence-note");
    if (typeof pct !== "number") {
      if (badge) badge.hidden = true;
      if (stat) stat.hidden = true;
      if (lowNote) lowNote.hidden = true;
      return;
    }
    const clamped = Math.max(0, Math.min(100, pct));
    if (lowNote) lowNote.hidden = clamped >= 50;
    const circumference = 97.4; // 2 * pi * r(15.5), matches the SVG ring
    if (badge && ring && pctLabel) {
      badge.hidden = false;
      pctLabel.textContent = `${clamped}%`;
      ring.style.strokeDashoffset = String(circumference);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          ring.style.strokeDashoffset = String(circumference - (clamped / 100) * circumference);
        });
      });
    }
    if (stat && value2 && fill) {
      stat.hidden = false;
      value2.textContent = `${clamped}%`;
      fill.style.width = "0%";
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          fill.style.width = `${clamped}%`;
        });
      });
    }
  }

  function newsSignalTag(ev) {
    if (!ev.bias || ev.bias === "neutral" || ev.bias === "unclear") return null;
    const tag = document.createElement("span");
    const dir = ev.bias === "bullish" ? "buy" : "sell";
    tag.className = "signal-tag signal-tag--" + dir;
    const ccy = ev.currency ? ev.currency + " " : "";
    tag.textContent = `${ccy}${dir === "buy" ? "BUY" : "SELL"}`;
    return tag;
  }

  function newsEventCard(ev) {
    const card = document.createElement("div");
    card.className = "news-card" + (ev.big ? " news-card--big" : "");
    card.dataset.eventKey = ev.event_key;

    const head = document.createElement("div");
    head.className = "news-card__head";
    const name = document.createElement("p");
    name.className = "news-card__name";
    name.textContent = ev.event_name;
    head.appendChild(name);
    const badge = document.createElement("span");
    badge.className = "news-card__badge news-card__badge--" + String(ev.importance || "").toLowerCase();
    badge.textContent = ev.importance || "—";
    head.appendChild(badge);

    const signalTag = newsSignalTag(ev);
    if (signalTag) head.appendChild(signalTag);

    card.appendChild(head);

    const meta = document.createElement("p");
    meta.className = "news-card__meta";
    const time = ev.date ? new Date(ev.date).toLocaleString(undefined, { hour: "2-digit", minute: "2-digit", month: "short", day: "numeric" }) : "";
    meta.textContent = [ev.currency, ev.country, time].filter(Boolean).join(" · ");
    card.appendChild(meta);

    const stats = document.createElement("div");
    stats.className = "news-card__stats";
    stats.innerHTML = `
      <div><span>Forecast</span><strong>${escapeHtmlClient(ev.forecast ?? "—")}</strong></div>
      <div><span>Previous</span><strong>${escapeHtmlClient(ev.previous ?? "—")}</strong></div>
      <div class="news-card__actual"><span>Actual</span><strong>${ev.locked ? "🔒" : escapeHtmlClient(ev.actual ?? (ev.released ? "—" : "Not out yet"))}</strong></div>
    `;
    card.appendChild(stats);

    if (ev.locked) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "scan-btn news-card__unlock";
      btn.textContent = "Unlock signal";
      btn.onclick = () => unlockNewsEvent(ev.event_key, card, btn, false);
      card.appendChild(btn);
    } else if (ev.big && ev.released) {
      const bias = document.createElement("p");
      bias.className = "news-card__bias";
      bias.textContent = ev.note || "";
      card.appendChild(bias);
    }

    return card;
  }

  async function unlockNewsEvent(eventKey, card, btn, pay) {
    btn.disabled = true;
    btn.textContent = pay ? "Paying…" : "Unlocking…";
    try {
      const session = await Auth.getSession();
      if (!session) throw new Error("Please log in first.");
      const res = await fetch("/api/news/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ event_key: eventKey, pay: Boolean(pay) })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data?.code === "no_news_unlocks" && data?.canPay) {
          showNewsStatus(data.error, true);
          btn.disabled = false;
          btn.textContent = `Pay ${data.creditsRequired} credits to unlock`;
          btn.onclick = () => unlockNewsEvent(eventKey, card, btn, true);
          return;
        }
        throw Object.assign(new Error(data?.error || "Could not unlock that signal."), { code: data?.code });
      }
      const fresh = newsEventCard({ ...data.event, note: data.note, bias: data.bias });
      card.replaceWith(fresh);
      if (typeof data.remaining === "number" && newsRemainingValue) newsRemainingValue.textContent = String(data.remaining);
      if (data.paid) {
        showNewsStatus(`Unlocked for ${NEWS_PAID_UNLOCK_CREDITS_LABEL} credits.`, false);
        refreshBalance();
      } else {
        showNewsStatus("", false);
      }
    } catch (err) {
      showNewsStatus(err.message || "Could not unlock that signal.", true);
      btn.disabled = false;
      btn.textContent = "Unlock signal";
    }
  }
  const NEWS_PAID_UNLOCK_CREDITS_LABEL = 2;

  async function loadNewsCalendar(force) {
    if (newsLoaded && !force) return;
    if (!newsList) return;
    try {
      const session = await Auth.getSession();
      if (!session) return;
      const res = await fetch("/api/news/calendar", { headers: { Authorization: `Bearer ${session.access_token}` } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Could not load today's news.");
      newsLoaded = true;
      if (newsRemainingValue) newsRemainingValue.textContent = typeof data.freeRemaining === "number" ? String(data.freeRemaining) : "—";
      newsList.querySelectorAll(".news-card").forEach((el) => el.remove());
      const events = Array.isArray(data.events) ? data.events : [];
      if (newsEmpty) newsEmpty.hidden = events.length > 0;
      // Big events first, then by scheduled time.
      events
        .sort((a, b) => (b.big - a.big) || new Date(a.date) - new Date(b.date))
        .forEach((ev) => newsList.appendChild(newsEventCard(ev)));
    } catch (err) {
      showNewsStatus(err.message || "Could not load today's news.", true);
    }
  }

  const referralLinkInput = document.getElementById("referral-link-input");
  const referralCopyBtn = document.getElementById("referral-copy-btn");
  const referralStats = document.getElementById("referral-stats");
  const referralCopyStatus = document.getElementById("referral-copy-status");
  let referralLoaded = false;
  let myReferralCode = null;
  async function getMyReferralCode() {
    if (myReferralCode) return myReferralCode;
    try {
      const session = await Auth.getSession();
      if (!session) return null;
      const res = await fetch("/api/referral/mine", { headers: { Authorization: `Bearer ${session.access_token}` } });
      if (!res.ok) return null;
      const data = await res.json();
      myReferralCode = data.code || null;
      return myReferralCode;
    } catch {
      return null;
    }
  }

  // --------------------------------------------------------------
  // Change email — Supabase's own updateUser({email}) sends a confirmation
  // link to the NEW address; nothing changes here until that link is
  // clicked, so this just confirms the request was sent.
  const changeEmailToggleBtn = document.getElementById("settings-change-email-toggle");
  const changeEmailForm = document.getElementById("settings-change-email-form");
  if (changeEmailToggleBtn && changeEmailForm) {
    changeEmailToggleBtn.addEventListener("click", () => {
      changeEmailForm.hidden = !changeEmailForm.hidden;
    });
  }
  if (changeEmailForm) {
    changeEmailForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = document.getElementById("settings-new-email");
      const btn = document.getElementById("settings-change-email-btn");
      const statusEl = document.getElementById("settings-change-email-status");
      const value = input.value.trim();
      statusEl.hidden = true;
      statusEl.classList.remove("credits-status--error");
      if (!value || !value.includes("@")) {
        statusEl.textContent = "Enter a valid email address.";
        statusEl.classList.add("credits-status--error");
        statusEl.hidden = false;
        return;
      }
      btn.disabled = true;
      btn.classList.add("is-loading");
      try {
        const { error } = await Auth.client.auth.updateUser({ email: value });
        if (error) {
          statusEl.textContent = Auth.friendlyError(error);
          statusEl.classList.add("credits-status--error");
          statusEl.hidden = false;
          return;
        }
        input.value = "";
        statusEl.textContent = "Check both your old and new inbox — Supabase needs both confirmed before the change takes effect.";
        statusEl.hidden = false;
      } catch {
        statusEl.textContent = "Could not reach the server.";
        statusEl.classList.add("credits-status--error");
        statusEl.hidden = false;
      } finally {
        btn.disabled = false;
        btn.classList.remove("is-loading");
      }
    });
  }

  // Self-service account deletion — requires typing DELETE to confirm, then
  // calls the server, which deprovisions any MetaApi broker account and
  // runs the self_delete_account() RPC (supabase/self_delete_account.sql).
  const deleteAcctToggle = document.getElementById("settings-delete-account-toggle");
  const deleteAcctConfirm = document.getElementById("settings-delete-account-confirm");
  if (deleteAcctToggle && deleteAcctConfirm) {
    deleteAcctToggle.addEventListener("click", () => {
      deleteAcctConfirm.hidden = !deleteAcctConfirm.hidden;
    });
  }
  const deleteAcctBtn = document.getElementById("settings-delete-account-confirm-btn");
  if (deleteAcctBtn) {
    deleteAcctBtn.addEventListener("click", async () => {
      const input = document.getElementById("settings-delete-account-input");
      const statusEl = document.getElementById("settings-delete-account-status");
      statusEl.hidden = true;
      statusEl.classList.remove("credits-status--error");
      if (input.value.trim() !== "DELETE") {
        statusEl.textContent = 'Type DELETE exactly (all caps) to confirm.';
        statusEl.classList.add("credits-status--error");
        statusEl.hidden = false;
        return;
      }
      deleteAcctBtn.disabled = true;
      statusEl.textContent = "Deleting your account…";
      statusEl.hidden = false;
      try {
        const session = await Auth.getSession();
        if (!session) return toLogin();
        const res = await fetch("/api/account", {
          method: "DELETE",
          headers: { Authorization: `Bearer ${session.access_token}` }
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          statusEl.textContent = (data && data.error) || "Could not delete your account.";
          statusEl.classList.add("credits-status--error");
          deleteAcctBtn.disabled = false;
          return;
        }
        await Auth.clearSession();
        window.location.href = "/";
      } catch {
        statusEl.textContent = "Could not reach the server.";
        statusEl.classList.add("credits-status--error");
        deleteAcctBtn.disabled = false;
      }
    });
  }

  // Change password (while already logged in) — separate from the
  // forgot-password email flow, for someone who just wants to update it.
  const changePwToggleBtn = document.getElementById("settings-change-password-toggle");
  const changePwForm = document.getElementById("settings-change-password-form");
  if (changePwToggleBtn && changePwForm) {
    changePwToggleBtn.addEventListener("click", () => {
      changePwForm.hidden = !changePwForm.hidden;
    });
  }
  const changePwShowBtn = document.querySelector('[data-toggle="settings-new-password"]');
  if (changePwShowBtn) {
    changePwShowBtn.addEventListener("click", () => {
      const input = document.getElementById("settings-new-password");
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      changePwShowBtn.textContent = show ? "Hide" : "Show";
    });
  }
  if (changePwForm) {
    changePwForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = document.getElementById("settings-new-password");
      const btn = document.getElementById("settings-change-password-btn");
      const statusEl = document.getElementById("settings-change-password-status");
      const value = input.value;
      statusEl.hidden = true;
      statusEl.classList.remove("credits-status--error");
      if (!value || value.length < 8) {
        statusEl.textContent = "Password must be at least 8 characters.";
        statusEl.classList.add("credits-status--error");
        statusEl.hidden = false;
        return;
      }
      btn.disabled = true;
      btn.classList.add("is-loading");
      try {
        const { error } = await Auth.client.auth.updateUser({ password: value });
        if (error) {
          statusEl.textContent = Auth.friendlyError(error);
          statusEl.classList.add("credits-status--error");
          statusEl.hidden = false;
          return;
        }
        input.value = "";
        statusEl.textContent = "Password updated.";
        statusEl.hidden = false;
        setTimeout(() => { changePwForm.hidden = true; statusEl.hidden = true; }, 2500);
      } catch {
        statusEl.textContent = "Could not reach the server.";
        statusEl.classList.add("credits-status--error");
        statusEl.hidden = false;
      } finally {
        btn.disabled = false;
        btn.classList.remove("is-loading");
      }
    });
  }

  // MT4/MT5 broker connection (MetaApi.cloud). The password field is
  // cleared and never kept client-side past the submit — it goes straight
  // to the server, which forwards it to MetaApi in the same request and
  // never writes it anywhere.
  // --------------------------------------------------------------
  let brokerLoaded = false;
  let preferencesLoaded = false;
  async function loadPreferences() {
    if (preferencesLoaded) return;
    const weeklyToggle = document.getElementById("settings-weekly-recap-toggle");
    const lowCreditToggle = document.getElementById("settings-low-credit-alert-toggle");
    if (!weeklyToggle && !lowCreditToggle) return;
    try {
      const session = await Auth.getSession();
      if (!session) return;
      const res = await fetch("/api/preferences", { headers: { Authorization: `Bearer ${session.access_token}` } });
      if (!res.ok) return;
      const data = await res.json();
      preferencesLoaded = true;
      if (weeklyToggle) weeklyToggle.checked = !data.weekly_recap_opt_out;
      if (lowCreditToggle) lowCreditToggle.checked = !data.low_credit_alert_opt_out;
    } catch {
      // Best-effort.
    }
  }

  function wirePreferenceToggle(toggleId, prefKey) {
    const toggle = document.getElementById(toggleId);
    if (!toggle) return;
    toggle.addEventListener("change", async () => {
      try {
        const session = await Auth.getSession();
        if (!session) return;
        await fetch("/api/preferences", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ [prefKey]: !toggle.checked })
        });
      } catch {
        // Best-effort.
      }
    });
  }
  wirePreferenceToggle("settings-weekly-recap-toggle", "weekly_recap_opt_out");
  wirePreferenceToggle("settings-low-credit-alert-toggle", "low_credit_alert_opt_out");

  async function loadBrokerAccount() {
    if (brokerLoaded) return;
    const connectedWrap = document.getElementById("broker-connected");
    const formWrap = document.getElementById("broker-connect-form");
    const notReadyWrap = document.getElementById("broker-not-ready");
    const paywallWrap = document.getElementById("broker-paywall");
    if (!connectedWrap || !formWrap) return;
    try {
      const session = await Auth.getSession();
      if (!session) return;
      const res = await fetch("/api/broker/mine", { headers: { Authorization: `Bearer ${session.access_token}` } });
      if (!res.ok) return;
      const data = await res.json();
      brokerLoaded = true;
      if (data.metaapiReady === false) {
        notReadyWrap.hidden = false;
        formWrap.hidden = true;
        connectedWrap.hidden = true;
        if (paywallWrap) paywallWrap.hidden = true;
        return;
      }
      if (!data.hasAccess && !data.account) {
        if (paywallWrap) paywallWrap.hidden = false;
        formWrap.hidden = true;
        connectedWrap.hidden = true;
        return;
      }
      if (paywallWrap) paywallWrap.hidden = true;
      if (data.account) {
        connectedWrap.hidden = false;
        formWrap.hidden = true;
        document.getElementById("broker-connected-label").textContent =
          `${data.account.platform.toUpperCase()} · ${data.account.login} (${data.account.server})`;
        document.getElementById("broker-connected-status").textContent =
          data.account.status === "connected" ? "Connected" : (data.account.status_detail || "Connecting…");
      } else {
        connectedWrap.hidden = true;
        formWrap.hidden = false;
      }
    } catch {
      // Best-effort.
    }
  }

  const brokerUnlockBtn = document.getElementById("broker-unlock-btn");
  if (brokerUnlockBtn) {
    brokerUnlockBtn.addEventListener("click", async () => {
      const statusEl = document.getElementById("broker-unlock-status");
      brokerUnlockBtn.disabled = true;
      brokerUnlockBtn.classList.add("is-loading");
      try {
        const session = await Auth.getSession();
        if (!session) { brokerUnlockBtn.disabled = false; brokerUnlockBtn.classList.remove("is-loading"); return; }
        const res = await fetch("/api/broker/checkout", {
          method: "POST",
          headers: { Authorization: `Bearer ${session.access_token}` }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.checkoutUrl) {
          if (statusEl) {
            statusEl.hidden = false;
            statusEl.textContent = data.error || "Could not start checkout. Please try again.";
          }
          brokerUnlockBtn.disabled = false;
          brokerUnlockBtn.classList.remove("is-loading");
          return;
        }
        window.open(data.checkoutUrl, "_blank", "noopener");
        if (statusEl) {
          statusEl.hidden = false;
          statusEl.textContent = "Checkout opened in a new tab — once you pay, come back and refresh this page.";
        }
        brokerUnlockBtn.disabled = false;
        brokerUnlockBtn.classList.remove("is-loading");
      } catch {
        if (statusEl) {
          statusEl.hidden = false;
          statusEl.textContent = "Could not reach checkout. Please try again.";
        }
        brokerUnlockBtn.disabled = false;
        brokerUnlockBtn.classList.remove("is-loading");
      }
    });
  }

  const brokerServerHelpToggle = document.getElementById("broker-server-help-toggle");
  const brokerServerHelp = document.getElementById("broker-server-help");
  if (brokerServerHelpToggle && brokerServerHelp) {
    brokerServerHelpToggle.addEventListener("click", () => {
      brokerServerHelp.hidden = !brokerServerHelp.hidden;
    });
  }

  const brokerPasswordToggle = document.getElementById("broker-password-toggle");
  const brokerPasswordInput = document.getElementById("broker-password");
  if (brokerPasswordToggle && brokerPasswordInput) {
    brokerPasswordToggle.addEventListener("click", () => {
      const showing = brokerPasswordInput.type === "text";
      brokerPasswordInput.type = showing ? "password" : "text";
      brokerPasswordToggle.textContent = showing ? "Show" : "Hide";
    });
  }

  const brokerConnectForm = document.getElementById("broker-connect-form");
  if (brokerConnectForm) {
    brokerConnectForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const platform = document.getElementById("broker-platform").value;
      const login = document.getElementById("broker-login").value.trim();
      const server = document.getElementById("broker-server").value.trim();
      const passwordInput = document.getElementById("broker-password");
      const password = passwordInput.value;
      const btn = document.getElementById("broker-connect-btn");
      const statusEl = document.getElementById("broker-status");
      if (!login || !server || !password) return;

      btn.disabled = true;
      btn.classList.add("is-loading");
      statusEl.hidden = true;
      try {
        const session = await Auth.getSession();
        if (!session) return toLogin();
        const res = await fetch("/api/broker/connect", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ platform, login, password, server })
        });
        const data = await res.json().catch(() => null);
        passwordInput.value = "";
        if (!res.ok) {
          statusEl.textContent = (data && data.error) || "Could not connect that account.";
          statusEl.classList.add("credits-status--error");
          statusEl.hidden = false;
          return;
        }
        brokerLoaded = false;
        loadBrokerAccount();
      } catch {
        statusEl.textContent = "Could not reach the server.";
        statusEl.classList.add("credits-status--error");
        statusEl.hidden = false;
      } finally {
        btn.disabled = false;
        btn.classList.remove("is-loading");
      }
    });
  }

  const brokerDisconnectBtn = document.getElementById("broker-disconnect-btn");
  if (brokerDisconnectBtn) {
    brokerDisconnectBtn.addEventListener("click", async () => {
      brokerDisconnectBtn.disabled = true;
      try {
        const session = await Auth.getSession();
        if (!session) return;
        await fetch("/api/broker/disconnect", {
          method: "DELETE",
          headers: { Authorization: `Bearer ${session.access_token}` }
        });
        brokerLoaded = false;
        loadBrokerAccount();
      } catch {
        brokerDisconnectBtn.disabled = false;
      }
    });
  }

  async function loadReferral(force) {
    if (!referralLinkInput) return;
    if (referralLoaded && !force) return;
    try {
      const session = await Auth.getSession();
      if (!session) return;
      const res = await fetch("/api/referral/mine", { headers: { Authorization: `Bearer ${session.access_token}` } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Could not load your referral link.");
      referralLoaded = true;
      myReferralCode = data.code || myReferralCode;
      referralLinkInput.value = data.link;
      if (referralStats) {
        let text = `${data.referredCount || 0} friend${data.referredCount === 1 ? "" : "s"} joined · ${data.paidCount || 0} bought credits · ${data.creditsEarned || 0} credits earned`;
        if (typeof data.percentile === "number" && data.totalReferrers > 1) {
          text += ` · Top ${data.percentile}% of referrers`;
        }
        referralStats.textContent = text;
      }
    } catch (err) {
      referralLinkInput.value = "Could not load your link.";
    }
  }

  if (referralCopyBtn) {
    referralCopyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(referralLinkInput.value);
        if (referralCopyStatus) {
          referralCopyStatus.textContent = "Copied!";
          referralCopyStatus.hidden = false;
          setTimeout(() => { referralCopyStatus.hidden = true; }, 2000);
        }
      } catch (_) {
        referralLinkInput.select();
      }
    });
  }

  let balanceWatchTimer = null;
  function startBalanceWatch() {
    const startingBalance = currentBalance;
    if (balanceWatchTimer) clearInterval(balanceWatchTimer);
    let ticks = 0;
    balanceWatchTimer = setInterval(async () => {
      ticks += 1;
      await refreshBalance();
      if (startingBalance !== null && currentBalance !== null && currentBalance > startingBalance) {
        showCreditsStatus(`Credits added! You now have ${currentBalance}.`, false);
        showGlobalToast(`✓ Credits added — you now have ${currentBalance}.`);
        clearInterval(balanceWatchTimer);
        balanceWatchTimer = null;
      } else if (ticks >= 24) {
        // ~2 minutes at 5s intervals — stop polling quietly, balance still
        // refreshes normally elsewhere.
        clearInterval(balanceWatchTimer);
        balanceWatchTimer = null;
      }
    }, 5000);
  }

  function openPayPanel(data) {
    activeOrderId = data.order.id;
    activePaypalOrder = data.order;
    payAmount.textContent = `$${Number(data.order.amount_usd).toFixed(2)}`;
    payBinanceId.textContent = data.payTo.binancePayId;

    // PayPal is optional and off unless the server has a handle configured, so
    // the panel never shows a dead button.
    if (payPaypal) {
      if (data.paypal && data.paypal.meUrl) {
        payPaypal.hidden = false;
        if (payPaypalLink) {
          payPaypalLink.href = data.paypal.meUrl;
          payPaypalLink.textContent = `Pay $${Number(data.order.amount_usd).toFixed(2)} with PayPal`;
        }
        if (payPaypalStatus) {
          payPaypalStatus.hidden = true;
          payPaypalStatus.textContent = "";
        }
        if (payPaypalSent) {
          payPaypalSent.disabled = false;
          payPaypalSent.textContent = "I've paid";
        }
      } else {
        payPaypal.hidden = true;
      }
    }

    payDone.hidden = true;
    payWaiting.hidden = false;
    payWaitingText.textContent = "Waiting for payment — this updates automatically once it's detected.";
    payPanel.hidden = false;
    payPanel.scrollIntoView({ behavior: "smooth", block: "start" });
    startOrderPoll();
  }

  function closePayPanel() {
    payPanel.hidden = true;
    activeOrderId = null;
    stopOrderPoll();
  }

  if (payCancelBtn) payCancelBtn.addEventListener("click", closePayPanel);

  if (payCopyBtn) {
    payCopyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(payBinanceId.textContent || "");
        payCopyBtn.textContent = "Copied!";
        setTimeout(() => { payCopyBtn.textContent = "Copy ID"; }, 1500);
      } catch {
        // Clipboard permission denied or unavailable — the ID is still
        // visible on screen for the user to select manually.
      }
    });
  }

  if (payPaypalSent) {
    payPaypalSent.addEventListener("click", async () => {
      payPaypalSent.disabled = true;
      payPaypalSent.textContent = "Telling the owner…";
      try {
        const session = await Auth.getSession();
        const res = await fetch("/api/credits/paypal-claim", {
          method: "POST",
          headers: {
            ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}),
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            orderId: activePaypalOrder ? activePaypalOrder.id : "",
            amount: activePaypalOrder ? Number(activePaypalOrder.amount_usd) : null,
            idempotencyKey: getPaymentClaimKey("paypal-order", activePaypalOrder?.id || "manual")
          })
        });
        const out = await res.json().catch(() => null);
        if (payPaypalStatus) {
          payPaypalStatus.hidden = false;
          payPaypalStatus.textContent = res.ok
            ? (out && out.message) || "The owner has been told."
            : (out && out.error) || "Could not send that just now.";
        }
        if (res.ok) clearPaymentClaimKey("paypal-order", activePaypalOrder?.id || "manual");
        payPaypalSent.textContent = "Sent";
      } catch {
        if (payPaypalStatus) {
          payPaypalStatus.hidden = false;
          payPaypalStatus.textContent = "Could not reach the server. Your payment is still recorded on PayPal's side.";
        }
        payPaypalSent.disabled = false;
        payPaypalSent.textContent = "I've paid";
      }
    });
  }

  function startOrderPoll() {
    stopOrderPoll();
    orderPollTimer = setInterval(checkOrderStatus, 5000);
    checkOrderStatus();
  }

  function stopOrderPoll() {
    if (orderPollTimer) {
      clearInterval(orderPollTimer);
      orderPollTimer = null;
    }
  }

  async function checkOrderStatus() {
    if (!activeOrderId) return;
    try {
      const session = await Auth.getSession();
      if (!session) return;
      const res = await fetch("/api/credits/orders", {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      if (!res.ok) return;
      const data = await res.json();
      const order = (data.orders || []).find((o) => o.id === activeOrderId);
      if (order && order.status === "paid") {
        stopOrderPoll();
        payWaiting.hidden = true;
        payDone.hidden = false;
        refreshBalance();
        setTimeout(closePayPanel, 3000);
      }
    } catch {
      // Keep polling — a single failed check is not worth surfacing.
    }
  }

  window.__vertexRefreshCredits = refreshBalance;

  // --------------------------------------------------------------
  // Help / support form.
  // --------------------------------------------------------------
  const helpForm = document.getElementById("help-form");
  const helpMessage = document.getElementById("help-message");
  const helpStatus = document.getElementById("help-status");
  const helpSubmitBtn = document.getElementById("help-submit-btn");

  if (helpForm) {
    helpForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = helpMessage.value.trim();
      if (!text) return;

      helpSubmitBtn.disabled = true;
      helpSubmitBtn.classList.add("is-loading");
      helpStatus.hidden = true;

      try {
        const session = await Auth.getSession();
        if (!session) return toLogin();
        const res = await fetch("/api/support", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ message: text })
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          helpStatus.textContent = (data && data.error) || "Could not send your message. Please try again.";
          helpStatus.classList.add("credits-status--error");
          helpStatus.hidden = false;
          return;
        }
        helpMessage.value = "";
        helpStatus.textContent = "Sent — thanks, we'll get back to you.";
        helpStatus.classList.remove("credits-status--error");
        helpStatus.hidden = false;
        // A fast confident AI reply can land within a couple seconds, so
        // check back shortly, then again a bit later in case it takes longer.
        setTimeout(loadHelpHistory, 2500);
        setTimeout(loadHelpHistory, 8000);
      } catch {
        helpStatus.textContent = "Could not reach the server. Please try again.";
        helpStatus.classList.add("credits-status--error");
        helpStatus.hidden = false;
      } finally {
        helpSubmitBtn.disabled = false;
        helpSubmitBtn.classList.remove("is-loading");
      }
    });
  }

  const helpHistoryWrap = document.getElementById("help-history");
  const helpHistoryList = document.getElementById("help-history-list");

  async function loadHelpHistory() {
    if (!helpHistoryWrap) return;
    try {
      const session = await Auth.getSession();
      if (!session) return;
      const res = await fetch("/api/support/mine", {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      if (!res.ok) return;
      const data = await res.json();
      const messages = Array.isArray(data.messages) ? data.messages : [];
      if (messages.length === 0) {
        helpHistoryWrap.hidden = true;
        return;
      }
      helpHistoryWrap.hidden = false;
      helpHistoryList.innerHTML = "";
      messages.forEach((m) => {
        const item = document.createElement("div");
        item.className = "help-item";
        let when = "";
        try { when = new Date(m.created_at).toLocaleString(); } catch {}
        const tagClass = m.status === "resolved" ? "help-item__tag--resolved" : "help-item__tag--open";
        const tagText = m.status === "resolved" ? "Answered" : "Open";
        item.innerHTML = `
          <div class="help-item__meta">
            <span class="help-item__tag ${tagClass}">${tagText}</span>
            <span>${when}</span>
          </div>
          <div class="help-item__text"></div>
        `;
        item.querySelector(".help-item__text").textContent = m.message;
        if (m.reply) {
          const replyEl = document.createElement("div");
          replyEl.className = "help-item__reply";
          replyEl.innerHTML = '<span class="help-item__reply-label">Reply</span>';
          const replyText = document.createElement("span");
          replyText.textContent = m.reply;
          replyEl.appendChild(replyText);
          item.appendChild(replyEl);
        }
        helpHistoryList.appendChild(item);
      });
    } catch {
      // Best-effort — leave whatever was last shown.
    }
  }

  const feedbackHistoryWrap = document.getElementById("feedback-history");
  const feedbackHistoryList = document.getElementById("feedback-history-list");

  async function loadFeedbackHistory() {
    if (!feedbackHistoryWrap) return;
    try {
      const session = await Auth.getSession();
      if (!session) return;
      const res = await fetch("/api/feedback/mine", {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      if (!res.ok) return;
      const data = await res.json();
      const messages = Array.isArray(data.messages) ? data.messages : [];
      if (messages.length === 0) {
        feedbackHistoryWrap.hidden = true;
        return;
      }
      feedbackHistoryWrap.hidden = false;
      feedbackHistoryList.innerHTML = "";
      messages.forEach((m) => {
        const item = document.createElement("div");
        item.className = "help-item";
        let when = "";
        try { when = new Date(m.created_at).toLocaleString(); } catch {}
        const STATUS_LABELS = { new: "New", planned: "Planned", done: "Done", dismissed: "Closed" };
        const tagClass = m.status === "done" ? "help-item__tag--resolved" : "help-item__tag--open";
        item.innerHTML = `
          <div class="help-item__meta">
            <span class="help-item__tag ${tagClass}">${STATUS_LABELS[m.status] || "New"}</span>
            <span>${when}</span>
          </div>
          <div class="help-item__text"></div>
        `;
        item.querySelector(".help-item__text").textContent = m.message;
        if (m.reply) {
          const replyEl = document.createElement("div");
          replyEl.className = "help-item__reply";
          replyEl.innerHTML = '<span class="help-item__reply-label">Q2</span>';
          const replyText = document.createElement("span");
          replyText.textContent = m.reply;
          replyEl.appendChild(replyText);
          item.appendChild(replyEl);
        }
        feedbackHistoryList.appendChild(item);
      });
    } catch {
      // Best-effort — leave whatever was last shown.
    }
  }

  const feedbackForm = document.getElementById("feedback-form");
  const feedbackMessage = document.getElementById("feedback-message");
  const feedbackStatus = document.getElementById("feedback-status");
  const feedbackSubmitBtn = document.getElementById("feedback-submit-btn");

  if (feedbackForm) {
    feedbackForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = feedbackMessage.value.trim();
      if (!text) return;

      feedbackSubmitBtn.disabled = true;
      feedbackSubmitBtn.classList.add("is-loading");
      feedbackStatus.hidden = true;

      try {
        const session = await Auth.getSession();
        if (!session) return toLogin();
        const res = await fetch("/api/feedback", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ message: text })
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          feedbackStatus.textContent = (data && data.error) || "Could not send your suggestion. Please try again.";
          feedbackStatus.classList.add("credits-status--error");
          feedbackStatus.hidden = false;
          return;
        }
        feedbackMessage.value = "";
        feedbackStatus.textContent = "Thanks — added to the build list.";
        feedbackStatus.classList.remove("credits-status--error");
        feedbackStatus.hidden = false;
        loadFeedbackHistory();
        // F-18: no automatic Q2 acknowledgment is written. Any historical
        // reply still appears; new feedback stays a build-list item.
      } catch {
        feedbackStatus.textContent = "Could not reach the server. Please try again.";
        feedbackStatus.classList.add("credits-status--error");
        feedbackStatus.hidden = false;
      } finally {
        feedbackSubmitBtn.disabled = false;
        feedbackSubmitBtn.classList.remove("is-loading");
      }
    });
  }

  // Register the install-only service worker (see public/sw.js) so mobile
  // browsers offer "Add to Home Screen" / the PWA install prompt.
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    });
  }

  // Android/desktop Chrome: capture the browser's own install prompt and
  // surface it as a button in Settings instead of waiting for the browser's
  // own (easy-to-miss) address-bar icon. iOS Safari has no such event — it
  // only supports the manual "Share -> Add to Home Screen" flow, so the
  // button there just stays hidden.
  let deferredInstallPrompt = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    const row = document.getElementById("settings-install-row");
    if (row) row.hidden = false;
  });
  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    const row = document.getElementById("settings-install-row");
    if (row) row.hidden = true;
  });
  const installBtn = document.getElementById("settings-install-btn");
  if (installBtn) {
    installBtn.addEventListener("click", async () => {
      if (!deferredInstallPrompt) return;
      installBtn.disabled = true;
      try {
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice;
      } catch {
        // Ignore — user dismissed it.
      } finally {
        deferredInstallPrompt = null;
        installBtn.disabled = false;
        const row = document.getElementById("settings-install-row");
        if (row) row.hidden = true;
      }
    });
  }
})();
