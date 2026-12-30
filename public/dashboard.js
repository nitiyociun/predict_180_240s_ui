/* ============================================================
   Predict.fun Pulse — Dashboard JavaScript
   Single-file, single-IIFE.

   Timer policy:
   ─ globalRefreshTimer  → ONE global setInterval that ticks every
                           second. Counts down from 10:00 and reloads
                           the page when it reaches 0:00. The
                           countdown is displayed in the page header.
                           The manual Refresh button clears it and
                           reloads immediately.
   ─ logsAutoTimer       → refreshes the logs data every 15 s when
                           that tab is active AND the checkbox is
                           ticked. Managed entirely inside
                           logsTab.sync().
   ─ debounce            → a one-shot setTimeout used only to
                           debounce the logs search input.

   No other timers exist anywhere in this file.
   ============================================================ */

(() => {
  "use strict";

  /* ══════════════════════════════════════════════════════════
     GLOBAL STATE
     ══════════════════════════════════════════════════════════ */
  const state = {
    tradingMode: "live", // "live" | "paper"  — unified Trading tab
    perfMode: "live", // "live" | "paper"  — Performance tab
    signalsMode: "all", // "all"  | "live" | "paper"  — Signals tab
    logsMode: "all", // "all"  | "live" | "paper"  — Logs tab
    poStatus: "OPEN",
    poCursors: [null],
    poCursorIdx: 0,
    matchCursors: [null],
    matchCursorIdx: 0,
    seriesSlug: "",
  };

  const poData = new Map();
  const matchData = new Map();

  const TABS = [
    "overview",
    "trading",
    "predict-orders",
    "matches",
    "signals",
    "performance",
    "logs",
  ];

  /* ══════════════════════════════════════════════════════════
     GLOBAL 10-MINUTE REFRESH TIMER  (single timer)
     ══════════════════════════════════════════════════════════ */
  const REFRESH_SECS = 10 * 60; // 600 seconds
  let refreshSecsLeft = REFRESH_SECS;
  const countdownEl = document.getElementById("refresh-countdown");

  function parseWindowIntervalSec(slug) {
    const m = String(slug || "").match(/-(\d+)([mh])$/i);
    if (!m) return 300;
    const val = Number(m[1]);
    return m[2].toLowerCase() === "h" ? val * 3600 : val * 60;
  }

  function renderCurrentWindow() {
    const pill = document.getElementById("current-window-pill");
    const slugEl = document.getElementById("current-window-slug");
    const timerEl = document.getElementById("current-window-timer");
    if (!pill || !slugEl || !timerEl) return;

    const slug = state.seriesSlug || "btc-updown-5m";
    const intervalSec = parseWindowIntervalSec(slug);
    const nowSec = Math.floor(Date.now() / 1000);
    const windowStartSec = Math.floor(nowSec / intervalSec) * intervalSec;
    const remainingSec = Math.max(0, windowStartSec + intervalSec - nowSec);
    const fullSlug = `${slug}-${windowStartSec}`;

    slugEl.textContent = fullSlug;
    pill.href = `https://predict.fun/market/${encodeURIComponent(fullSlug)}`;

    const h = Math.floor(remainingSec / 3600);
    const m = Math.floor((remainingSec % 3600) / 60);
    const s = remainingSec % 60;
    timerEl.textContent =
      h > 0
        ? `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
        : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function renderCountdown() {
    if (!countdownEl) return;
    const m = Math.floor(refreshSecsLeft / 60);
    const s = String(refreshSecsLeft % 60).padStart(2, "0");
    countdownEl.textContent = `Auto-refresh in ${m}:${s}`;
    countdownEl.classList.add("visible");
  }

  function tickCountdown() {
    refreshSecsLeft--;
    if (refreshSecsLeft <= 0) {
      window.location.reload();
      return;
    }
    renderCountdown();
    renderCurrentWindow();
    if (
      refreshSecsLeft % 15 === 0 &&
      document.getElementById("tab-signals")?.style.display === ""
    ) {
      signalsTab.load(true);
    }
  }

  // Single interval — ticks every second, fires page reload at 0.
  // renderCountdown() shows the initial "10:00" immediately without
  // decrementing, then the interval decrements from the next tick on.
  renderCountdown();
  renderCurrentWindow();
  const globalRefreshTimer = setInterval(tickCountdown, 1000);

  // Manual refresh button — resets the countdown and reloads.
  document.getElementById("refresh-btn").addEventListener("click", () => {
    clearInterval(globalRefreshTimer);
    window.location.reload();
  });

  /* ══════════════════════════════════════════════════════════
     UTILITY HELPERS
     ══════════════════════════════════════════════════════════ */
  function esc(v) {
    return String(v ?? "").replace(
      /[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
    );
  }

  function renderLogData(raw) {
    if (!raw) return "";
    let obj;
    try {
      obj = JSON.parse(raw);
    } catch {
      return `<span class="ld-str">${esc(raw)}</span>`;
    }
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
      return `<span class="ld-str">${esc(raw)}</span>`;
    }
    return Object.entries(obj)
      .map(([k, v]) => {
        let valHtml;
        if (v === null || v === undefined) {
          valHtml = `<span class="ld-null">null</span>`;
        } else if (typeof v === "boolean") {
          valHtml = v
            ? `<span class="ld-true">true</span>`
            : `<span class="ld-false">false</span>`;
        } else if (typeof v === "number") {
          valHtml = `<span class="ld-num">${esc(String(v))}</span>`;
        } else if (typeof v === "object") {
          valHtml = `<span class="ld-json">${esc(JSON.stringify(v) ?? String(v))}</span>`;
        } else {
          valHtml = `<span class="ld-str">${esc(String(v))}</span>`;
        }
        return `<span class="ld-key">${esc(k)}</span><span class="ld-eq">=</span>${valHtml}`;
      })
      .join('<span class="ld-sep">  </span>');
  }

  function fmt(ts) {
    if (!ts) return "—";
    return new Date(ts).toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }

  function fmtSmart(ts) {
    if (!ts) return "—";
    const d = new Date(ts);
    const tsMs = d.getTime();
    if (isNaN(tsMs)) return `<span class="ts-cell">${esc(String(ts))}</span>`;
    const full = d.toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const nowMs = Date.now();
    const diffMs = nowMs - tsMs;
    const diffS = Math.floor(diffMs / 1000);
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const isToday = tsMs >= todayStart.getTime();

    let relative;
    if (!isToday) {
      // Older than today — show date only, no relative toggle needed.
      return `<span class="ts-cell">${full}</span>`;
    } else if (diffS < 60) {
      relative = diffS <= 5 ? "just now" : `${diffS}s ago`;
    } else if (diffS < 3600) {
      relative = `${Math.floor(diffS / 60)}m ago`;
    } else {
      relative = `${Math.floor(diffS / 3600)}h ago`;
    }

    return `<span class="ts-cell ts-relative" data-full="${esc(full)}" data-relative="${esc(relative)}" title="${esc(full)}">${esc(relative)}</span>`;
  }

  document.addEventListener("click", (e) => {
    const span = e.target.closest(".ts-relative");
    if (!span) return;
    const showing = span.dataset.showing || "relative";
    if (showing === "relative") {
      span.textContent = span.dataset.full;
      span.dataset.showing = "full";
    } else {
      span.textContent = span.dataset.relative;
      span.dataset.showing = "relative";
    }
  });

  function shortHash(h) {
    return h ? h.slice(0, 8) + "…" + h.slice(-6) : "—";
  }

  function weiToUsdt(wei) {
    if (!wei) return "—";
    return (Number(BigInt(wei)) / 1e18).toFixed(4);
  }

  function nullDash(v) {
    return v == null || v === "" ? "—" : v;
  }

  function priceFmt(v) {
    if (v == null || v === "") return "—";
    const n = Number(v);
    return (n > 1 ? n / 1e18 : n).toFixed(4);
  }

  function numFmt(v, d) {
    return v == null || v === "" ? "—" : Number(v).toFixed(d);
  }

  function parseExec(o) {
    let exec = o.execution_data;
    if (typeof exec === "string") {
      try {
        exec = JSON.parse(exec);
      } catch {}
    }
    return exec;
  }

  /* ── Row / card builders ──────────────────────────────── */
  function loadingRow(cols) {
    return `<tr><td colspan="${cols}"><div class="state-box"><div class="spinner"></div></div></td></tr>`;
  }

  function emptyRow(cols, msg) {
    return `<tr><td colspan="${cols}"><div class="state-box"><div class="state-icon">📭</div><div class="state-msg">${esc(msg)}</div></div></td></tr>`;
  }

  function errorRow(cols, msg) {
    return `<tr><td colspan="${cols}"><div class="state-box"><div class="state-icon">⚠️</div><div class="state-msg">${esc(msg)}</div></div></td></tr>`;
  }

  function setReloadLoading(btn, loading) {
    if (!btn) return;
    btn.disabled = loading;
    btn.classList.toggle("is-loading", loading);
  }

  function detail(key, val) {
    return `<div class="detail-item"><div class="detail-key">${esc(key)}</div><div class="detail-val">${nullDash(val)}</div></div>`;
  }

  function resultBadge(r) {
    if (r === "WIN") return '<span class="badge badge-up">WIN</span>';
    if (r === "LOSS") return '<span class="badge badge-down">LOSS</span>';
    if (r === "EXITED") return '<span class="badge badge-market">EXITED</span>';
    if (r === "PUSH") return '<span class="badge badge-market">PUSH</span>';
    if (r === "UNFILLED")
      return '<span class="badge badge-market">UNFILLED</span>';
    return '<span class="badge badge-open">PENDING</span>';
  }

  function snapBadge(sec) {
    const cls =
      sec === 180
        ? "badge-snap-180"
        : sec === 240
          ? "badge-snap-240"
          : "badge-market";
    return `<span class="badge ${cls}">${nullDash(sec)}s</span>`;
  }

  function card(label, value, cls) {
    return `<div class="card"><div class="card-label">${label}</div><div class="card-value ${cls || ""}">${value}</div></div>`;
  }

  function pnlSpan(v) {
    if (v == null) return "—";
    const n = Number(v);
    return `<span class="pnl ${n >= 0 ? "pnl-pos" : "pnl-neg"}">${n >= 0 ? "+" : ""}${n.toFixed(4)}</span>`;
  }

  function candleTsLink(ts) {
    if (ts == null || ts === "") return "—";
    const sec = Math.floor(Number(ts) / 1000);
    return `<a class="hash candle-ts-link" data-candle-sec="${sec}" href="#" rel="noopener noreferrer">${esc(String(ts))}</a>`;
  }

  document.addEventListener("click", (e) => {
    const a = e.target.closest(".candle-ts-link");
    if (!a) return;
    e.preventDefault();
    const slug = state.seriesSlug || "btc-updown-5m";
    window.open(
      `https://predict.fun/market/${slug}-${a.dataset.candleSec}`,
      "_blank",
      "noopener,noreferrer",
    );
  });

  /* ── URL helpers ──────────────────────────────────────── */
  function getQueryParam(name) {
    return new URLSearchParams(window.location.search).get(name);
  }

  function setQueryParam(name, value) {
    const url = new URL(window.location);
    url.searchParams.set(name, value);
    window.history.pushState({}, "", url);
  }

  /* ══════════════════════════════════════════════════════════
     TAB SWITCHING
     ══════════════════════════════════════════════════════════ */
  function activateTab(id) {
    document.querySelectorAll(".tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.tab === id);
    });
    TABS.forEach((t) => {
      const el = document.getElementById("tab-" + t);
      if (el) el.style.display = t === id ? "" : "none";
    });
    if (id === "overview") loadDashboard();
    if (id === "trading") tradingTab.load();
    if (id === "predict-orders") loadPredictOrders();
    if (id === "matches") loadMatches();
    if (id === "signals") signalsTab.load();
    if (id === "performance") perfTab.load();
    if (id === "logs") logsTab.load();
    logsTab.sync(id === "logs");
    setQueryParam("tab", id);
  }

  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => activateTab(btn.dataset.tab));
  });

  /* ══════════════════════════════════════════════════════════
     PREDICT.FUN ORDERS STATUS FILTER
     ══════════════════════════════════════════════════════════ */
  document.querySelectorAll("[data-pstatus]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document
        .querySelectorAll("[data-pstatus]")
        .forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.poStatus = btn.dataset.pstatus;
      state.poCursors = [null];
      state.poCursorIdx = 0;
      loadPredictOrders();
    });
  });

  /* ══════════════════════════════════════════════════════════
     MODAL
     ══════════════════════════════════════════════════════════ */
  document.getElementById("modal-close").addEventListener("click", closeModal);
  document.getElementById("modal").addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeModal();
  });

  function openModal(title, html) {
    document.getElementById("modal-title").textContent = title;
    document.getElementById("modal-body").innerHTML = html;
    document.getElementById("modal").classList.add("open");
  }

  function closeModal() {
    document.getElementById("modal").classList.remove("open");
  }

  /* ══════════════════════════════════════════════════════════
     OVERVIEW
     ══════════════════════════════════════════════════════════ */
  async function loadDashboard() {
    try {
      const res = await fetch("/api/dashboard?page=0");
      const json = await res.json();
      if (!json.success) throw new Error(json.error);
      const ov = json.overview;
      if (json.seriesSlug) {
        state.seriesSlug = json.seriesSlug;
        renderCurrentWindow();
      }
      document.getElementById("ov-total").textContent = ov.totalOrders;
      document.getElementById("ov-usdt").textContent =
        ov.totalUsdt.toFixed(2) + " USDT";
      document.getElementById("ov-up").textContent = ov.upCount;
      document.getElementById("ov-down").textContent = ov.downCount;
      document.getElementById("network-label").textContent = "Live";
    } catch {
      document.getElementById("network-label").textContent = "Error";
    }
  }

  /* ══════════════════════════════════════════════════════════
     TRADE DETAIL MODAL HELPERS
     ══════════════════════════════════════════════════════════ */
  function showDbDetail(o) {
    const exec = parseExec(o);
    const html =
      '<div class="section-subtitle">Order Information</div>' +
      '<div class="detail-grid">' +
      detail("Database ID", o.id) +
      detail("Event", o.event) +
      detail("Direction", o.direction === "UP" ? "▲ UP" : "▼ DOWN") +
      detail("Created At", fmt(o.created_at)) +
      detail(
        "Candle Open TS",
        o.candle_open_ts ? new Date(o.candle_open_ts).toLocaleString() : "—",
      ) +
      detail("Snapshot Seconds", o.snapshot_seconds + "s") +
      "</div>" +
      '<div class="section-subtitle">Strategy Information</div>' +
      '<div class="detail-grid">' +
      detail("Probability UP", (o.probability_up * 100).toFixed(2) + "%") +
      detail("Confidence", Math.round(o.confidence * 100) + "%") +
      detail("Threshold", Math.round(o.threshold * 100) + "%") +
      "</div>" +
      '<div class="section-subtitle">Execution Information</div>' +
      '<div class="detail-grid">' +
      detail("Mode", o.dry_run === 1 ? "Paper (dry run)" : "Live") +
      detail("Market ID", nullDash(o.market_id)) +
      detail("Order Amount", o.order_amount_usdt + " USDT") +
      detail("Entry Price Per Share", priceFmt(o.entry_price_per_share)) +
      detail("Shares Bought", nullDash(o.shares_bought)) +
      detail("Predict.fun Order ID", o.order_id) +
      detail("Order Hash", o.order_hash) +
      detail(
        "Execution Data (JSON)",
        typeof exec === "object" ? JSON.stringify(exec, null, 2) : String(exec),
      ) +
      "</div>" +
      '<div class="section-subtitle">Settlement Information</div>' +
      '<div class="detail-grid">' +
      detail("Result Status", o.result_status || "PENDING") +
      detail("Resolved Outcome", nullDash(o.resolved_outcome)) +
      detail("Market Ends At", fmt(o.market_ends_at)) +
      detail("Gross Payout", nullDash(o.gross_payout_usdt)) +
      detail("Fees", nullDash(o.fee_usdt)) +
      detail("Net PnL", nullDash(o.net_pnl_usdt)) +
      detail("ROI Percentage", nullDash(o.roi_pct)) +
      detail("Resolved At", fmt(o.resolved_at)) +
      "</div>" +
      '<div id="modal-exit-monitor"></div>' +
      tradeContextHtml(o) +
      '<div class="section-subtitle">Logs for this candle</div>' +
      '<div class="modal-logs" id="modal-logs">Loading…</div>';
    openModal(
      o.dry_run === 1 ? "Paper Trade Details" : "Live Trade Details",
      html,
    );
    loadModalLogs(o.candle_open_ts, o.id);
  }

  function tradeContextHtml(o) {
    const spread =
      o.best_ask != null && o.best_bid != null
        ? (o.best_ask - o.best_bid).toFixed(4)
        : null;
    let cfg = null;
    if (o.config_json) {
      try {
        cfg = JSON.stringify(JSON.parse(o.config_json), null, 2);
      } catch {
        cfg = o.config_json;
      }
    }
    const real =
      o.actual_price != null
        ? '<div class="section-subtitle">Real fill (from Predict.fun)</div>' +
          '<div class="detail-grid">' +
          detail("Actual price", numFmt(o.actual_price, 4)) +
          detail("Expected price", priceFmt(o.entry_price_per_share)) +
          detail(
            "Slippage vs expected",
            numFmt(o.slippage_pct, 2) + "% (+ = paid more)",
          ) +
          detail("Actual shares (net)", numFmt(o.actual_shares, 6)) +
          detail("Actual fee", numFmt(o.actual_fee_usdt, 6) + " USDT") +
          detail("Tx hash", nullDash(o.actual_tx_hash)) +
          "</div>"
        : o.dry_run === 0
          ? '<div class="section-subtitle">Real fill</div><div class="detail-val" style="color:var(--subtle);margin-bottom:12px">Not recorded yet (filled in when the trade settles)</div>'
          : "";
    return (
      '<div class="section-subtitle">Signal</div>' +
      '<div class="detail-grid">' +
      detail("Model", nullDash(o.model_type)) +
      detail("BTC price at signal", nullDash(o.price_usdt)) +
      detail("BTC price at snapshot", nullDash(o.snapshot_price_usdt)) +
      detail("BTC price at candle open", nullDash(o.candle_open_price)) +
      "</div>" +
      '<div class="section-subtitle">Market at decision time</div>' +
      '<div class="detail-grid">' +
      detail("Best ask", numFmt(o.best_ask, 4)) +
      detail("Best bid", numFmt(o.best_bid, 4)) +
      detail("Spread", nullDash(spread)) +
      detail(
        "Ask liquidity",
        o.ask_liquidity_usdt == null
          ? "—"
          : numFmt(o.ask_liquidity_usdt, 2) + " USDT",
      ) +
      detail(
        "Expected return",
        o.expected_return == null
          ? "—"
          : (o.expected_return * 100).toFixed(2) + "%",
      ) +
      "</div>" +
      '<div class="section-subtitle">Timing</div>' +
      '<div class="detail-grid">' +
      detail(
        "Signal arrived",
        o.signal_age_ms == null
          ? "—"
          : (o.signal_age_ms / 1000).toFixed(1) + "s after candle open",
      ) +
      detail(
        "Order book fetch",
        o.book_fetch_ms == null ? "—" : o.book_fetch_ms + " ms",
      ) +
      detail(
        "Total processing",
        o.process_ms == null ? "—" : o.process_ms + " ms",
      ) +
      "</div>" +
      real +
      (cfg
        ? '<div class="section-subtitle">Settings used</div><pre>' +
          esc(cfg) +
          "</pre>"
        : "")
    );
  }

  function renderModalExitMonitor(logs, orderId) {
    const container = document.getElementById("modal-exit-monitor");
    if (!container || !Array.isArray(logs)) return;

    const exitState = {};
    let hasExit = false;
    for (const l of logs.slice().reverse()) {
      if (l.tag !== "EXIT" || !l.data) continue;
      let d;
      try {
        d = JSON.parse(l.data);
      } catch {
        continue;
      }
      if (d.recordId && orderId && d.recordId !== orderId) continue;
      hasExit = true;
      Object.assign(exitState, d);
    }
    if (!hasExit) return;

    container.innerHTML =
      '<div class="section-subtitle">Exit / Stop-Loss Monitor</div>' +
      '<div class="detail-grid">' +
      detail("Exit Status", nullDash(exitState.status)) +
      detail("Exit Reason", nullDash(exitState.reason)) +
      detail("UT Bot Signal (S)", numFmt(exitState.S, 2)) +
      detail("Exit Level (BTC)", numFmt(exitState.exitLevel, 2)) +
      detail("Exit BTC Price", numFmt(exitState.btcPrice, 2)) +
      detail("Exit Share Price", numFmt(exitState.shareSellPrice, 4)) +
      detail("Exit Order ID", nullDash(exitState.exitOrderId)) +
      detail("Exit At", fmt(exitState.exitAt)) +
      "</div>";
  }

  async function loadModalLogs(candleTs, orderId) {
    const el = document.getElementById("modal-logs");
    if (!el) return;
    try {
      const res = await fetch("/api/logs?ref=" + encodeURIComponent(candleTs));
      const json = await res.json();
      if (!json.success) throw new Error(json.error);
      renderModalExitMonitor(json.logs, orderId);
      el.textContent = json.logs.length
        ? json.logs
            .slice()
            .reverse()
            .map(
              (l) =>
                fmt(l.ts) +
                "  [" +
                l.tag +
                "] " +
                l.message +
                (l.data ? "  " + l.data : ""),
            )
            .join("\n")
        : "No logs for this candle (older trades have none).";
    } catch (e) {
      el.textContent = "Could not load logs: " + e.message;
    }
  }

  /* ══════════════════════════════════════════════════════════
     UNIFIED TRADING TAB
     ══════════════════════════════════════════════════════════ */
  const tradingTab = (() => {
    const COLS = 14;
    const data = new Map();
    let page = 0;
    let requestId = 0;
    const $ = (id) => document.getElementById("trading-" + id);

    const filterIds = ["snapshot", "direction", "result"];
    filterIds.forEach((id) => {
      $("filter-" + id).addEventListener("change", () => {
        page = 0;
        load();
      });
    });
    $("filter-clear")?.addEventListener("click", () => {
      filterIds.forEach((id) => {
        $("filter-" + id).value = "";
      });
      page = 0;
      load();
    });

    // Wire the per-tab mode toggle
    document.querySelectorAll("[data-trading-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.dataset.tradingMode === state.tradingMode) return;
        document
          .querySelectorAll("[data-trading-mode]")
          .forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.tradingMode = btn.dataset.tradingMode;
        page = 0;
        load();
        setQueryParam("tmode", state.tradingMode);
      });
    });

    async function load() {
      const isLive = state.tradingMode === "live";
      const endpoint = isLive ? "/api/live-trades" : "/api/paper-trades";
      const titleEl = document.getElementById("trading-title");
      const reloadBtn = $("reload");
      if (titleEl)
        titleEl.textContent = isLive ? "Live Trades" : "Paper Trades (Dry-Run)";

      const currentRequest = ++requestId;
      const params = new URLSearchParams({ page });
      filterIds.forEach((id) => {
        const value = $("filter-" + id).value;
        if (value) params.set(id, value);
      });
      setReloadLoading(reloadBtn, true);
      $("tbody").innerHTML = loadingRow(COLS);
      try {
        const res = await fetch(endpoint + "?" + params);
        const json = await res.json();
        if (currentRequest !== requestId) return;
        if (!json.success) throw new Error(json.error);

        const s = json.stats;
        $("stats").innerHTML =
          card("Total", s.total, "accent") +
          card("Pending", s.pending, "") +
          card("Wins", s.wins, "up") +
          card("Losses", s.losses, "down") +
          card("Pushes", s.pushes, "") +
          card("Invested", s.totalInvested.toFixed(2) + " USDT", "gold") +
          card("Gross Payout", s.totalGrossPayout.toFixed(2) + " USDT", "") +
          card("Fees", s.totalFees.toFixed(4) + " USDT", "") +
          card(
            "Net PnL",
            (s.totalNetPnl >= 0 ? "+" : "") +
              s.totalNetPnl.toFixed(2) +
              " USDT",
            s.totalNetPnl >= 0 ? "up" : "down",
          ) +
          card("Avg ROI", s.avgRoiPct.toFixed(2) + "%", "") +
          card("Win Rate", (s.winRate * 100).toFixed(1) + "%", "");

        $("calib").innerHTML = ""; // calibration lives in the Performance tab

        const p = json.pagination;
        $("meta").textContent = p.total + " trades";
        $("page-info").textContent =
          "Page " + (p.page + 1) + " of " + (p.pages || 1);
        $("prev").disabled = p.page === 0;
        $("next").disabled = p.page >= p.pages - 1;

        data.clear();
        const trades = json.trades || [];
        if (!trades.length) {
          $("tbody").innerHTML = emptyRow(
            COLS,
            filterIds.some((id) => $("filter-" + id).value)
              ? "No trades match these filters"
              : isLive
                ? "No live trades yet"
                : "No paper trades yet",
          );
          return;
        }

        $("tbody").innerHTML = trades
          .map((o) => {
            data.set(String(o.id), o);
            const dir =
              o.direction === "UP"
                ? '<span class="badge badge-up">▲ UP</span>'
                : '<span class="badge badge-down">▼ DOWN</span>';
            const confPct = Math.round(o.confidence * 100);
            const conf = `<div class="conf-bar"><div class="bar-track"><div class="bar-fill" style="width:${confPct}%"></div></div><span>${confPct}%</span></div>`;
            const net = Number(o.net_pnl_usdt);
            const netCell =
              o.net_pnl_usdt == null
                ? "—"
                : `<span class="pnl ${net >= 0 ? "pnl-pos" : "pnl-neg"}">${net >= 0 ? "+" : ""}${net.toFixed(4)}</span>`;
            const cells = [
              fmtSmart(o.created_at),
              candleTsLink(o.candle_open_ts),
              snapBadge(o.snapshot_seconds),
              dir,
              conf,
              o.order_amount_usdt + " USDT",
              priceFmt(o.entry_price_per_share),
              numFmt(o.shares_bought, 4),
              resultBadge(o.result_status),
              nullDash(o.resolved_outcome),
              numFmt(o.fee_usdt, 4),
              netCell,
              o.roi_pct == null ? "—" : numFmt(o.roi_pct, 2) + "%",
              '<button class="btn btn-sm" data-action="detail">Details</button>',
            ];
            return `<tr data-id="${o.id}"><td>${cells.join("</td><td>")}</td></tr>`;
          })
          .join("");
      } catch (e) {
        if (currentRequest === requestId)
          $("tbody").innerHTML = errorRow(COLS, e.message);
      } finally {
        if (currentRequest === requestId) setReloadLoading(reloadBtn, false);
      }
    }

    $("tbody").addEventListener("click", (e) => {
      if (!e.target.closest('[data-action="detail"]')) return;
      const row = e.target.closest("tr[data-id]");
      const o = row && data.get(row.dataset.id);
      if (o) showDbDetail(o);
    });
    $("prev").addEventListener("click", () => {
      page--;
      load();
    });
    $("next").addEventListener("click", () => {
      page++;
      load();
    });
    $("reload")?.addEventListener("click", () => load());

    return { load };
  })();

  /* ══════════════════════════════════════════════════════════
     PREDICT.FUN ORDERS
     ══════════════════════════════════════════════════════════ */
  async function loadPredictOrders() {
    document.getElementById("po-tbody").innerHTML = loadingRow(7);
    const cursor = state.poCursors[state.poCursorIdx];
    const params =
      "/api/predict-orders?status=" +
      state.poStatus +
      (cursor ? "&cursor=" + cursor : "");
    try {
      const res = await fetch(params);
      const json = await res.json();
      if (!json.success) throw new Error(json.error);

      const orders = json.data || [];
      document.getElementById("po-meta").textContent =
        orders.length + " orders";
      document.getElementById("po-prev").disabled = state.poCursorIdx === 0;
      document.getElementById("po-next").disabled = !json.cursor;
      document.getElementById("po-page-info").textContent =
        "Page " + (state.poCursorIdx + 1) + (json.cursor ? "+" : "");

      if (json.cursor && state.poCursors.length <= state.poCursorIdx + 1) {
        state.poCursors.push(json.cursor);
      }

      if (!orders.length) {
        document.getElementById("po-tbody").innerHTML = emptyRow(
          7,
          "No " + state.poStatus.toLowerCase() + " orders",
        );
        return;
      }

      poData.clear();
      document.getElementById("po-tbody").innerHTML = orders
        .map((o) => {
          poData.set(o.id, o);
          const statusBadge =
            o.status === "FILLED"
              ? '<span class="badge badge-filled">FILLED</span>'
              : '<span class="badge badge-open">OPEN</span>';
          return `<tr data-id="${o.id}">
          <td><span class="hash">${shortHash(o.id)}</span></td>
          <td><span class="badge badge-market">${esc(o.strategy)}</span></td>
          <td>${statusBadge}</td>
          <td>${weiToUsdt(o.amount)} USDT</td>
          <td>${weiToUsdt(o.amountFilled)} USDT</td>
          <td><span class="hash">${shortHash(o.order?.hash)}</span></td>
          <td><button class="btn btn-sm" data-action="po-detail">Details</button></td>
        </tr>`;
        })
        .join("");
    } catch (e) {
      document.getElementById("po-tbody").innerHTML = errorRow(7, e.message);
    }
  }

  document.getElementById("po-tbody").addEventListener("click", (e) => {
    const btn = e.target.closest('[data-action="po-detail"]');
    if (!btn) return;
    const row = btn.closest("tr[data-id]");
    if (!row) return;
    const o = poData.get(row.dataset.id);
    if (o) showPoDetail(o);
  });

  document.getElementById("po-prev").addEventListener("click", () => {
    state.poCursorIdx--;
    loadPredictOrders();
  });
  document.getElementById("po-next").addEventListener("click", () => {
    state.poCursorIdx++;
    loadPredictOrders();
  });

  function showPoDetail(o) {
    const html =
      '<div class="detail-grid">' +
      detail("ID", o.id) +
      detail("Status", o.status) +
      detail("Strategy", o.strategy) +
      detail("Amount", weiToUsdt(o.amount) + " USDT") +
      detail("Filled", weiToUsdt(o.amountFilled) + " USDT") +
      detail("Market ID", o.marketId) +
      detail("Hash", o.order?.hash ?? "—") +
      detail("Token ID", o.order?.tokenId ?? "—") +
      "</div>" +
      '<div style="font-size:11px;color:var(--subtle);margin-bottom:8px;">Raw Response</div>' +
      "<pre>" +
      JSON.stringify(o, null, 2) +
      "</pre>";
    openModal("Predict.fun Order Details", html);
  }

  /* ══════════════════════════════════════════════════════════
     TRADE MATCHES
     ══════════════════════════════════════════════════════════ */
  async function loadMatches() {
    document.getElementById("match-tbody").innerHTML = loadingRow(7);
    const cursor = state.matchCursors[state.matchCursorIdx];
    const params = "/api/predict-matches" + (cursor ? "?cursor=" + cursor : "");
    try {
      const res = await fetch(params);
      const json = await res.json();
      if (!json.success) throw new Error(json.error);

      const matches = json.data || [];
      document.getElementById("match-meta").textContent =
        matches.length + " matches";
      document.getElementById("match-prev").disabled =
        state.matchCursorIdx === 0;
      document.getElementById("match-next").disabled = !json.cursor;
      document.getElementById("match-page-info").textContent =
        "Page " + (state.matchCursorIdx + 1) + (json.cursor ? "+" : "");

      if (
        json.cursor &&
        state.matchCursors.length <= state.matchCursorIdx + 1
      ) {
        state.matchCursors.push(json.cursor);
      }

      if (!matches.length) {
        document.getElementById("match-tbody").innerHTML = emptyRow(
          7,
          "No matches found",
        );
        return;
      }

      matchData.clear();
      document.getElementById("match-tbody").innerHTML = matches
        .map((m) => {
          matchData.set(m.transactionHash || m.taker?.hash, m);
          const outcome = m.taker?.outcome?.name ?? "—";
          const outBadge =
            outcome.toUpperCase() === "UP"
              ? '<span class="badge badge-up">▲ UP</span>'
              : outcome.toUpperCase() === "DOWN"
                ? '<span class="badge badge-down">▼ DOWN</span>'
                : `<span class="badge badge-market">${esc(outcome)}</span>`;
          const price = m.priceExecuted
            ? (Number(m.priceExecuted) * 100).toFixed(2) + "¢"
            : "—";
          const txHash = m.transactionHash || "—";
          return `<tr data-id="${m.transactionHash || m.taker?.hash}">
          <td>${fmtSmart(m.executedAt)}</td>
          <td>${esc(m.market?.title ?? "—")}</td>
          <td>${outBadge}</td>
          <td>${price}</td>
          <td>${weiToUsdt(m.amountFilled)} USDT</td>
          <td><span class="hash">${shortHash(txHash)}</span></td>
          <td><button class="btn btn-sm" data-action="match-detail">Details</button></td>
        </tr>`;
        })
        .join("");
    } catch (e) {
      document.getElementById("match-tbody").innerHTML = errorRow(7, e.message);
    }
  }

  document.getElementById("match-tbody").addEventListener("click", (e) => {
    const btn = e.target.closest('[data-action="match-detail"]');
    if (!btn) return;
    const row = btn.closest("tr[data-id]");
    if (!row) return;
    const m = matchData.get(row.dataset.id);
    if (m) showMatchDetail(m);
  });

  document.getElementById("match-prev").addEventListener("click", () => {
    state.matchCursorIdx--;
    loadMatches();
  });
  document.getElementById("match-next").addEventListener("click", () => {
    state.matchCursorIdx++;
    loadMatches();
  });

  function showMatchDetail(m) {
    const price = m.priceExecuted
      ? (Number(m.priceExecuted) * 100).toFixed(4) + "¢"
      : "—";
    const html =
      '<div class="detail-grid">' +
      detail("Market", m.market?.title ?? "—") +
      detail("Executed At", fmt(m.executedAt)) +
      detail("Outcome", m.taker?.outcome?.name ?? "—") +
      detail("Price", price) +
      detail("Amount Filled", weiToUsdt(m.amountFilled) + " USDT") +
      detail("Tx Hash", m.transactionHash ?? "—") +
      detail("Taker Hash", m.taker?.hash ?? "—") +
      detail("Settlement ID", m.settlementId ?? "—") +
      "</div>" +
      '<div style="font-size:11px;color:var(--subtle);margin-bottom:8px;">Raw Response</div>' +
      "<pre>" +
      JSON.stringify(m, null, 2) +
      "</pre>";
    openModal("Trade Match Details", html);
  }

  /* ══════════════════════════════════════════════════════════
     SIGNALS TAB  — with Live / Dry-Run / All mode toggle
     ══════════════════════════════════════════════════════════ */
  const signalsTab = (() => {
    const $ = (id) => document.getElementById("signals-" + id);
    let page = 0;
    let loading = false;
    const COLS = 11;

    // Wire the per-tab mode toggle (All / Live only / Dry-Run only)
    document.querySelectorAll("[data-signals-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.dataset.signalsMode === state.signalsMode) return;
        document
          .querySelectorAll("[data-signals-mode]")
          .forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.signalsMode = btn.dataset.signalsMode;
        page = 0;
        load();
      });
    });

    function outcomeBadge(o) {
      const cls =
        o === "TRADED"
          ? "badge-up"
          : o === "SKIPPED"
            ? "badge-skip"
            : o === "FAILED"
              ? "badge-down"
              : "badge-market";
      return `<span class="badge ${cls}">${esc(o)}</span>`;
    }

    async function load(quiet = false) {
      if (quiet && loading) return;
      loading = true;
      const reloadBtn = $("reload");
      setReloadLoading(reloadBtn, true);
      if (!quiet) $("tbody").innerHTML = loadingRow(COLS);
      const params = new URLSearchParams({ page });
      if ($("outcome").value) params.set("outcome", $("outcome").value);
      if (state.signalsMode === "live") params.set("dry_run", "0");
      if (state.signalsMode === "paper") params.set("dry_run", "1");
      try {
        const res = await fetch("/api/signals?" + params);
        const json = await res.json();
        if (!json.success) throw new Error(json.error);

        $("stats").innerHTML = json.stats.byOutcome
          .map((r) =>
            card(
              r.outcome,
              r.count,
              r.outcome === "TRADED"
                ? "up"
                : r.outcome === "FAILED"
                  ? "down"
                  : r.outcome === "SKIPPED"
                    ? "gold"
                    : "",
            ),
          )
          .join("");

        const sh = json.stats.shadow;
        $("shadow").innerHTML = sh.length
          ? '<div class="calib-title">Skipped and rejected signals — shadow trades</div>' +
            "<table><thead><tr><th>Reason</th><th>Signals</th><th>Settled</th><th>Wins</th><th>Losses</th><th>Would-be win rate</th><th>Would-be net PnL</th></tr></thead><tbody>" +
            sh
              .map((r) => {
                const wr = r.win_rate_pct;
                return `<tr>
                <td>${esc(r.rule)}</td><td>${r.skipped}</td><td>${r.settled}</td>
                <td>${r.wins}</td><td>${r.losses}</td>
                <td>${wr == null ? "—" : Number(wr).toFixed(1) + "%"}</td>
                <td><span class="pnl ${r.net_pnl >= 0 ? "pnl-pos" : "pnl-neg"}">${r.net_pnl >= 0 ? "+" : ""}${r.net_pnl.toFixed(4)}</span></td>
              </tr>`;
              })
              .join("") +
            "</tbody></table>" +
            '<div class="state-msg" style="padding-top:6px">A positive would-be PnL means the rule skipped trades that would have made money.</div>'
          : "";

        const p = json.pagination;
        $("meta").textContent = p.total + " signals";
        $("page-info").textContent =
          "Page " + (p.page + 1) + " of " + (p.pages || 1);
        $("prev").disabled = p.page === 0;
        $("next").disabled = p.page >= p.pages - 1;

        $("tbody").innerHTML = json.signals.length
          ? json.signals
              .map((g) => {
                const dir =
                  g.direction === "UP"
                    ? '<span class="badge badge-up">▲ UP</span>'
                    : g.direction === "DOWN"
                      ? '<span class="badge badge-down">▼ DOWN</span>'
                      : esc(nullDash(g.direction));
                const traded = g.outcome === "TRADED";
                const result = traded ? g.order_result_status : g.shadow_status;
                const pnl = traded ? g.order_net_pnl_usdt : g.shadow_net_pnl;
                const pending = traded
                  ? Boolean(g.order_row_id)
                  : g.outcome === "SKIPPED" &&
                    g.market_id != null &&
                    g.net_shares != null &&
                    g.amount_usdt != null;
                return `<tr>
                <td>${fmtSmart(g.created_at)}</td>
                <td>${candleTsLink(g.candle_open_ts)}</td>
                <td>${snapBadge(g.snapshot_seconds)}</td>
                <td>${dir}</td>
                <td>${g.confidence == null ? "—" : (g.confidence * 100).toFixed(1) + "%"}</td>
                <td>${outcomeBadge(g.outcome)}</td>
                <td class="reason">${esc(g.reason ?? "")}</td>
                <td>${numFmt(g.entry_price, 4)}</td>
                <td>${g.expected_return == null ? "—" : (g.expected_return * 100).toFixed(2) + "%"}</td>
                <td>${result ? resultBadge(result) : pending ? resultBadge(null) : "—"}</td>
                <td>${pnl == null ? "—" : `<span class="pnl ${Number(pnl) >= 0 ? "pnl-pos" : "pnl-neg"}">${Number(pnl) >= 0 ? "+" : ""}${Number(pnl).toFixed(4)}</span>`}</td>
              </tr>`;
              })
              .join("")
          : emptyRow(COLS, "No signals yet");
      } catch (e) {
        $("tbody").innerHTML = errorRow(COLS, esc(e.message));
      } finally {
        loading = false;
        setReloadLoading(reloadBtn, false);
      }
    }

    $("prev").addEventListener("click", () => {
      page--;
      load();
    });
    $("next").addEventListener("click", () => {
      page++;
      load();
    });
    $("outcome").addEventListener("change", () => {
      page = 0;
      load();
    });
    $("reload")?.addEventListener("click", () => load());
    return { load };
  })();

  /* ══════════════════════════════════════════════════════════
     LOGS TAB  — with mode toggle + single auto-refresh timer
     ══════════════════════════════════════════════════════════ */
  const logsTab = (() => {
    const $ = (id) => document.getElementById("logs-" + id);
    let page = 0,
      logsAutoTimer = null,
      active = false,
      tagsLoaded = "";

    // Wire the per-tab mode toggle (All / Live only / Dry-Run only)
    document.querySelectorAll("[data-logs-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.dataset.logsMode === state.logsMode) return;
        document
          .querySelectorAll("[data-logs-mode]")
          .forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.logsMode = btn.dataset.logsMode;
        page = 0;
        tagsLoaded = ""; // force tag list refresh
        load();
      });
    });

    function msgClass(m) {
      return /reject|fail|error|insufficient|no .*liquidity|unresolved|not accepting/i.test(
        m,
      )
        ? "tag-bad"
        : /saved|settled|submitted|placed|obtained/i.test(m)
          ? "tag-ok"
          : "tag-badge";
    }

    // Build the fetch URL, including optional dry_run filter
    function logsUrl() {
      const params = new URLSearchParams({ page });
      if ($("tag").value) params.set("tag", $("tag").value);
      if ($("q").value.trim()) params.set("q", $("q").value.trim());
      if (state.logsMode === "live") params.set("dry_run", "0");
      if (state.logsMode === "paper") params.set("dry_run", "1");
      return "/api/logs?" + params;
    }

    async function load() {
      const reloadBtn = $("reload");
      setReloadLoading(reloadBtn, true);
      try {
        const res = await fetch(logsUrl());
        const json = await res.json();
        if (!json.success) throw new Error(json.error);

        // Rebuild tag dropdown only when list changes
        const key = json.tags.join("|");
        if (key !== tagsLoaded) {
          const cur = $("tag").value;
          $("tag").innerHTML =
            '<option value="">All</option>' +
            json.tags
              .map((t) => `<option value="${esc(t)}">${esc(t)}</option>`)
              .join("");
          $("tag").value = cur;
          tagsLoaded = key;
        }

        const p = json.pagination;
        $("meta").textContent =
          p.total + " entries · " + new Date().toLocaleTimeString();
        $("page-info").textContent =
          "Page " + (p.page + 1) + " of " + (p.pages || 1);
        $("prev").disabled = p.page === 0;
        $("next").disabled = p.page >= p.pages - 1;

        $("tbody").innerHTML = json.logs.length
          ? json.logs
              .map(
                (l) =>
                  `<tr>
                <td>${fmtSmart(l.ts)}</td>
                <td>${l.candle_open_ts == null ? "—" : candleTsLink(l.candle_open_ts)}</td>
                <td><span class="badge tag-badge">${esc(l.tag)}</span></td>
                <td class="log-msg"><span class="badge ${msgClass(l.message)}" style="white-space:normal">${esc(l.message)}</span></td>
                <td class="log-data-cell"><div class="log-data">${renderLogData(l.data)}</div></td>
              </tr>`,
              )
              .join("")
          : emptyRow(5, "No logs found");
      } catch (e) {
        $("tbody").innerHTML = errorRow(5, esc(e.message));
      } finally {
        setReloadLoading(reloadBtn, false);
      }
    }

    // sync() is called every time the logs tab becomes active or inactive.
    // It is the ONLY place logsAutoTimer is created/cleared.
    function sync(isActive) {
      active = isActive;
      clearInterval(logsAutoTimer);
      logsAutoTimer = null;
      if (active && $("auto").checked) {
        logsAutoTimer = setInterval(() => {
          if (page === 0) load();
        }, 15_000);
      }
    }

    $("prev").addEventListener("click", () => {
      page--;
      load();
    });
    $("next").addEventListener("click", () => {
      page++;
      load();
    });
    $("tag").addEventListener("change", () => {
      page = 0;
      load();
    });

    let debounce;
    $("q").addEventListener("input", () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        page = 0;
        load();
      }, 300);
    });

    $("auto").addEventListener("change", () => sync(active));
    $("reload")?.addEventListener("click", () => load());

    return { load, sync };
  })();

  /* ══════════════════════════════════════════════════════════
     TRADING PERFORMANCE TAB  (includes hourly breakdown)
     ══════════════════════════════════════════════════════════ */
  const perfTab = (() => {
    const DIR_COLS = 6;
    const DAILY_COLS = 12;
    const HOURLY_COLS = 8;

    // Wire the per-tab mode toggle
    document.querySelectorAll("[data-perf-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.dataset.perfMode === state.perfMode) return;
        document
          .querySelectorAll("[data-perf-mode]")
          .forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.perfMode = btn.dataset.perfMode;
        load();
        setQueryParam("pmode", state.perfMode);
      });
    });

    async function loadDailyStops() {
      const tbody = document.getElementById("perf-daily-stop-tbody");
      if (!tbody) return;
      const amount = Number(document.getElementById("daily-stop-amount").value);
      const multiplier = Number(
        document.getElementById("daily-stop-multiplier").value,
      );
      const limit = document.getElementById("daily-stop-limit");
      if (!(
        amount > 0 &&
        multiplier > 0 &&
        Number.isFinite(amount * multiplier)
      )) {
        tbody.innerHTML = errorRow(9, "Enter a positive amount and multiplier");
        return;
      }
      limit.textContent = `Daily limits ±${(amount * multiplier).toFixed(2)} USDT`;
      tbody.innerHTML = loadingRow(9);
      const params = new URLSearchParams({
        mode: state.perfMode,
        amount,
        multiplier,
      });
      try {
        const res = await fetch("/api/performance/daily-stops?" + params);
        const data = await res.json();
        if (!res.ok || !data.success)
          throw new Error(data.error || "Daily stop simulation unavailable");
        const rows = data.rows || [];
        const tfoot = document.getElementById("perf-daily-stop-tfoot");
        tbody.innerHTML = rows.length
          ? rows
              .map(
                (r) => `<tr>
          <td>${esc(r.date)}</td><td><span class="badge ${r.stop_reason === "PROFIT" ? "badge-up" : r.stop_reason === "LOSS" ? "badge-down" : "badge-market"}">${esc(r.stop_reason || "No stop")}</span></td>
          <td>${r.stop_at_trade == null ? "—" : Number(r.stop_at_trade)}</td>
          <td>${esc(r.stop_time_utc ? r.stop_time_utc.slice(11, 19) : "—")}</td>
          <td>${pnlSpan(r.peak_pnl)}</td><td>${pnlSpan(r.lowest_pnl)}</td>
          <td>${pnlSpan(r.end_pnl)}</td><td>${Number(r.total_trades)}</td>
          <td>${pnlSpan(r.pnl_if_stopped)}</td></tr>`,
              )
              .join("")
          : emptyRow(9, "No settled trades yet");
        if (tfoot) {
          if (rows.length) {
            const sumIfStopped = rows.reduce(
              (acc, r) =>
                acc + (r.pnl_if_stopped != null ? Number(r.pnl_if_stopped) : 0),
              0,
            );
            tfoot.innerHTML = `<tr class="summary-row"><td colspan="8" style="text-align:right;font-weight:600;">Sum P&amp;L if stopped</td><td>${pnlSpan(sumIfStopped)}</td></tr>`;
          } else {
            tfoot.innerHTML = "";
          }
        }
      } catch (e) {
        tbody.innerHTML = errorRow(9, e.message);
      }
    }

    document
      .getElementById("daily-stop-form")
      ?.addEventListener("submit", (event) => {
        event.preventDefault();
        void loadDailyStops();
      });

    async function loadExitPolicyComparison() {
      const el = document.getElementById("perf-exit-policy");
      if (!el) return;
      try {
        const response = await fetch("/api/performance/exit-policy");
        const data = await response.json();
        if (!response.ok || !data.success)
          throw new Error("Comparison unavailable");
        const c = data.coverage || {};
        const rows = data.policies || [];
        const names = {
          hold: "Hold to expiry",
          current: "Current exits",
          confirmed_reversal: "Confirmed reversal",
        };
        el.innerHTML =
          `<p>Paired trials: ${Number(c.paired || 0)} · Pending: ${Number(c.pending || 0)} · Incomplete: ${Number(c.incomplete || 0)} · Unpriced: ${Number(c.unpriced || 0)}</p>` +
          (rows.length
            ? "<table><thead><tr><th>Policy</th><th>Trials</th><th>Losses</th><th>Net PnL</th><th>Mean PnL</th><th>Worst trade</th><th>Max drawdown</th></tr></thead><tbody>" +
              rows
                .map(
                  (r) =>
                    `<tr><td>${names[r.policy] || "Unknown"}</td><td>${Number(r.trials)}</td><td>${Number(r.losing_trials)}</td><td>${Number(r.net_pnl_usdt).toFixed(4)}</td><td>${Number(r.mean_pnl_usdt).toFixed(4)}</td><td>${Number(r.worst_pnl_usdt).toFixed(4)}</td><td>${Number(r.max_drawdown_usdt).toFixed(4)}</td></tr>`,
                )
                .join("") +
              "</tbody></table>"
            : "<p>No complete paired trials yet.</p>");
      } catch {
        el.textContent =
          "Comparison unavailable. Check migration 003 and the worker.";
      }
    }

    function renderCalib(cal) {
      const el = document.getElementById("perf-calib");
      const section = document.getElementById("perf-calib-section");
      if (!el) return;
      if (!cal || !cal.length) {
        if (section) section.style.display = "none";
        return;
      }
      if (section) section.style.display = "";
      el.innerHTML =
        "<table><thead><tr>" +
        "<th>Confidence</th><th>Trades</th><th>Wins</th>" +
        "<th>Mean confidence</th><th>Real win rate</th><th>Brier score</th><th>Avg entry</th><th>Net PnL</th>" +
        "</tr></thead><tbody>" +
        cal
          .map((r) => {
            const lo = Math.round(r.bucket * 100);
            const hi = Math.min(lo + 5, 100);
            const rangeLabel = lo === hi ? `${lo}%` : `${lo}–${hi}%`;
            const good = r.win_rate >= r.mean_confidence;
            return `<tr>
            <td>${rangeLabel}</td><td>${r.trades}</td><td>${r.wins}</td>
            <td>${(r.mean_confidence * 100).toFixed(1)}%</td>
            <td><span class="pnl ${good ? "pnl-pos" : "pnl-neg"}">${(r.win_rate * 100).toFixed(1)}%</span></td>
            <td>${r.brier_score.toFixed(3)}</td>
            <td>${r.avg_entry == null ? "—" : r.avg_entry.toFixed(3)}</td>
            <td><span class="pnl ${r.net_pnl >= 0 ? "pnl-pos" : "pnl-neg"}">${r.net_pnl >= 0 ? "+" : ""}${r.net_pnl.toFixed(4)}</span></td>
          </tr>`;
          })
          .join("") +
        "</tbody></table>";
    }

    /* ── heatmap helpers ───────────────────────────────────── */
    function cellStyle(winRate) {
      if (winRate === null) return "";
      const deviation = winRate - 0.5;
      const intensity = Math.min(Math.abs(deviation) * 2.4, 1);
      if (deviation > 0) {
        const r = Math.round(13 + intensity * (55 - 13));
        const g = Math.round(23 + intensity * (211 - 23));
        const b = Math.round(36 + intensity * (90 - 36));
        const textL = intensity > 0.45 ? "#061a12" : "#37d39a";
        return `background:rgb(${r},${g},${b});color:${textL};`;
      }
      const r = Math.round(13 + intensity * (200 - 13));
      const g = Math.round(16 + intensity * (40 - 16));
      const b = Math.round(26 + intensity * (60 - 26));
      const textL = intensity > 0.45 ? "#1a000a" : "#ff7185";
      return `background:rgb(${r},${g},${b});color:${textL};`;
    }

    function sigLabel(p) {
      if (p === null) return "";
      if (p < 0.05) return "★";
      if (p < 0.1) return "~";
      return "";
    }

    function sigBadge(p) {
      if (p === null) return '<span class="subtle">—</span>';
      if (p < 0.05)
        return `<span class="badge badge-up" title="p=${p.toFixed(3)}">★ p=${p.toFixed(3)}</span>`;
      if (p < 0.1)
        return `<span class="badge badge-skip" title="p=${p.toFixed(3)}">~ p=${p.toFixed(3)}</span>`;
      return `<span style="color:var(--muted);font-size:11px">p=${p.toFixed(3)}</span>`;
    }

    function renderHourly(rows) {
      const heatmapEl = document.getElementById("hourly-heatmap");
      const tbody = document.getElementById("hourly-tbody");
      if (!heatmapEl || !tbody) return;

      if (!rows || !rows.length) {
        heatmapEl.innerHTML =
          '<div class="state-box" style="grid-column:1/-1"><div class="state-icon">📭</div><div class="state-msg">No settled trades yet</div></div>';
        tbody.innerHTML = emptyRow(HOURLY_COLS, "No settled trades yet");
        return;
      }

      const byHour = new Map(rows.map((r) => [r.hour, r]));

      heatmapEl.innerHTML = Array.from({ length: 24 }, (_, h) => {
        const r = byHour.get(h);
        if (!r) {
          return `<div class="hm-cell hm-cell-empty" title="Hour ${String(h).padStart(2, "0")}:00 — no data">
            <span class="hm-cell-hour">${String(h).padStart(2, "0")}h</span>
            <span>—</span>
          </div>`;
        }
        const wr = r.win_rate;
        const pct = wr !== null ? (wr * 100).toFixed(0) + "%" : "—";
        const sig = sigLabel(r.p_value);
        const title = [
          `Hour ${String(h).padStart(2, "0")}:00`,
          `Trades: ${r.trades}`,
          `Wins: ${r.wins}  Losses: ${r.losses}`,
          wr !== null ? `Win rate: ${(wr * 100).toFixed(1)}%` : "",
          `Net PnL: ${r.net_pnl >= 0 ? "+" : ""}${r.net_pnl.toFixed(4)}`,
          r.p_value !== null
            ? `p-value: ${r.p_value.toFixed(3)}`
            : "Too few trades for significance test",
        ]
          .filter(Boolean)
          .join("\n");
        return `<div class="hm-cell" style="${cellStyle(wr)}" title="${esc(title)}">
          <span class="hm-cell-hour">${String(h).padStart(2, "0")}h</span>
          <span class="hm-cell-wr">${pct}</span>
          ${sig ? `<span class="hm-cell-sig">${sig}</span>` : ""}
        </div>`;
      }).join("");

      // Table
      tbody.innerHTML = rows
        .map((r) => {
          const wr = r.win_rate;
          const lr =
            r.wins + r.losses > 0 ? r.losses / (r.wins + r.losses) : null;
          const wrFmt =
            wr !== null
              ? `<span class="pnl ${wr >= 0.5 ? "pnl-pos" : "pnl-neg"}">${(wr * 100).toFixed(1)}%</span>`
              : "—";
          const lrFmt =
            lr !== null
              ? `<span class="pnl ${lr > 0.5 ? "pnl-neg" : "pnl-pos"}">${(lr * 100).toFixed(1)}%</span>`
              : "—";
          return `<tr>
          <td><span class="badge badge-market">${String(r.hour).padStart(2, "0")}:00</span></td>
          <td>${r.trades}</td>
          <td><span class="pnl pnl-pos">${r.wins}</span></td>
          <td><span class="pnl pnl-neg">${r.losses}</span></td>
          <td>${wrFmt}</td>
          <td>${lrFmt}</td>
          <td>${pnlSpan(r.net_pnl)}</td>
          <td>${sigBadge(r.p_value)}</td>
        </tr>`;
        })
        .join("");
    }

    async function load() {
      void loadDailyStops();
      const dirTbody = document.getElementById("perf-dir-tbody");
      const dailyTbody = document.getElementById("perf-daily-tbody");
      const entryTbody = document.getElementById("perf-entry-tbody");
      const edgeTbody = document.getElementById("perf-edge-tbody");
      const meta = document.getElementById("perf-meta");
      const calibEl = document.getElementById("perf-calib");
      const heatmapEl = document.getElementById("hourly-heatmap");
      const hourlyTbody = document.getElementById("hourly-tbody");

      dirTbody.innerHTML = loadingRow(DIR_COLS);
      dailyTbody.innerHTML = loadingRow(DAILY_COLS);
      if (entryTbody) entryTbody.innerHTML = loadingRow(6);
      if (edgeTbody) edgeTbody.innerHTML = loadingRow(6);
      if (calibEl)
        calibEl.innerHTML =
          '<div class="state-box"><div class="spinner"></div></div>';
      if (heatmapEl)
        heatmapEl.innerHTML =
          '<div class="state-box" style="grid-column:1/-1"><div class="spinner"></div></div>';
      if (hourlyTbody) hourlyTbody.innerHTML = loadingRow(HOURLY_COLS);

      try {
        const mode = "?mode=" + encodeURIComponent(state.perfMode);
        const sections = [
          "summary",
          "directional",
          "daily",
          "calibration",
          "entry-price",
          "edge",
          "hourly",
        ];
        const results = await Promise.all(
          sections.map(async (section) => {
            const path =
              section === "hourly"
                ? "/api/hourly-performance"
                : "/api/performance/" + section;
            const response = await fetch(path + mode);
            const payload = await response.json();
            if (!response.ok || !payload.success)
              throw new Error(payload.error || `Failed to load ${section}`);
            return payload;
          }),
        );
        const [
          summaryJson,
          directionalJson,
          dailyJson,
          calibrationJson,
          entryJson,
          edgeJson,
          hourlyJson,
        ] = results;

        meta.textContent =
          (state.perfMode === "live" ? "Live" : "Dry-Run") +
          " · " +
          (summaryJson.totalSettled ?? 0) +
          " settled trades";

        void loadExitPolicyComparison();
        // Confidence calibration
        renderCalib(calibrationJson.calibration || []);

        // Entry Price Breakdown
        const entryRows = entryJson.entryPrice || [];
        if (entryTbody) {
          entryTbody.innerHTML = entryRows.length
            ? entryRows
                .map((r) => {
                  const losses = r.trades - r.wins;
                  const wr = r.trades > 0 ? r.wins / r.trades : null;
                  return `<tr>
                  <td>$${r.entry.toFixed(2)}</td>
                  <td>${r.trades}</td>
                  <td><span class="pnl pnl-pos">${r.wins}</span></td>
                  <td><span class="pnl pnl-neg">${losses}</span></td>
                  <td>${wr == null ? "—" : (wr * 100).toFixed(1) + "%"}</td>
                  <td>${pnlSpan(r.net_pnl)}</td>
                </tr>`;
                })
                .join("")
            : emptyRow(6, "No settled trades yet");
        }

        // Edge Breakdown
        const edgeRows = edgeJson.edge || [];
        if (edgeTbody) {
          edgeTbody.innerHTML = edgeRows.length
            ? edgeRows
                .map((r) => {
                  const losses = r.trades - r.wins;
                  const wr = r.trades > 0 ? r.wins / r.trades : null;
                  return `<tr>
                  <td><span class="badge badge-market">${esc(r.edge_bucket)}</span></td>
                  <td>${r.trades}</td>
                  <td><span class="pnl pnl-pos">${r.wins}</span></td>
                  <td><span class="pnl pnl-neg">${losses}</span></td>
                  <td>${wr == null ? "—" : (wr * 100).toFixed(1) + "%"}</td>
                  <td>${pnlSpan(r.net_pnl)}</td>
                </tr>`;
                })
                .join("")
            : emptyRow(6, "No settled trades yet");
        }

        // Directional Performance
        const dir = directionalJson.directional || [];
        dirTbody.innerHTML = dir.length
          ? dir
              .map((r) => {
                const wr = r.won + r.lost > 0 ? r.won / (r.won + r.lost) : null;
                const badge =
                  r.direction === "UP"
                    ? '<span class="badge badge-up">▲ UP</span>'
                    : '<span class="badge badge-down">▼ DOWN</span>';
                return `<tr>
                <td>${badge}</td>
                <td>${r.signals}</td>
                <td><span class="pnl pnl-pos">${r.won}</span></td>
                <td><span class="pnl pnl-neg">${r.lost}</span></td>
                <td>${wr == null ? "—" : (wr * 100).toFixed(1) + "%"}</td>
                <td>${pnlSpan(r.pnl)}</td>
              </tr>`;
              })
              .join("")
          : emptyRow(DIR_COLS, "No settled trades yet");

        // Daily Summary
        const daily = dailyJson.daily || [];
        dailyTbody.innerHTML = daily.length
          ? daily
              .map((r) => {
                const wr =
                  r.wins + r.losses > 0 ? r.wins / (r.wins + r.losses) : null;
                return `<tr>
                <td>${new Date(r.date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</td>
                <td>${r.trades}</td>
                <td><span class="pnl pnl-pos">${r.wins}</span></td>
                <td><span class="pnl pnl-neg">${r.losses}</span></td>
                <td>${wr == null ? "—" : (wr * 100).toFixed(1) + "%"}</td>
                <td>${pnlSpan(r.gross_win)}</td>
                <td>${pnlSpan(-r.gross_loss)}</td>
                <td>${r.profit_factor != null ? numFmt(r.profit_factor, 2) : r.gross_win > 0 && r.gross_loss === 0 ? "∞" : "—"}</td>
                <td>${pnlSpan(r.total_pnl)}</td>
                <td>${r.trades > 0 && r.total_pnl != null ? pnlSpan(r.total_pnl / r.trades) : "—"}</td>
                <td>${r.filled_usdt != null ? Number(r.filled_usdt).toFixed(2) + " USDT" : "—"}</td>
                <td>${r.roi != null ? numFmt(r.roi, 2) + "%" : "—"}</td>
              </tr>`;
              })
              .join("")
          : emptyRow(DAILY_COLS, "No settled trades yet");

        // Hourly breakdown
        renderHourly(hourlyJson.rows || []);
      } catch (e) {
        dirTbody.innerHTML = errorRow(DIR_COLS, e.message);
        dailyTbody.innerHTML = errorRow(DAILY_COLS, e.message);
        if (calibEl) calibEl.innerHTML = "";
        if (entryTbody) entryTbody.innerHTML = errorRow(6, e.message);
        if (edgeTbody) edgeTbody.innerHTML = errorRow(6, e.message);
        if (heatmapEl)
          heatmapEl.innerHTML = `<div class="state-box" style="grid-column:1/-1"><div class="state-icon">⚠️</div><div class="state-msg">${esc(e.message)}</div></div>`;
        if (hourlyTbody)
          hourlyTbody.innerHTML = errorRow(HOURLY_COLS, e.message);
      }
    }

    return { load };
  })();

  /* ══════════════════════════════════════════════════════════
     BOOT — restore tab/mode from URL, then activate
     ══════════════════════════════════════════════════════════ */
  (function boot() {
    // Restore trading mode
    const savedTmode = getQueryParam("tmode");
    if (savedTmode === "paper") {
      state.tradingMode = "paper";
      document.querySelectorAll("[data-trading-mode]").forEach((b) => {
        b.classList.toggle("active", b.dataset.tradingMode === "paper");
      });
    }

    // Restore performance mode
    const savedPmode = getQueryParam("pmode");
    if (savedPmode === "paper") {
      state.perfMode = "paper";
      document.querySelectorAll("[data-perf-mode]").forEach((b) => {
        b.classList.toggle("active", b.dataset.perfMode === "paper");
      });
    }

    // Restore and activate tab
    let savedTab = getQueryParam("tab");
    // legacy alias
    if (
      savedTab === "db-orders" ||
      savedTab === "live-trades" ||
      savedTab === "paper-trades"
    ) {
      savedTab = "trading";
    }
    if (savedTab && TABS.includes(savedTab)) {
      activateTab(savedTab);
      if (savedTab !== "overview") loadDashboard();
    } else {
      activateTab("overview");
    }
  })();
})();
