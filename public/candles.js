(() => {
  "use strict";

  const WINDOW_MS = 300_000;
  const input = document.getElementById("window-start");
  const status = document.getElementById("window-status");
  let windowStart = Math.floor(Date.now() / WINDOW_MS) * WINDOW_MS;
  let followCurrent = true;
  let loading = false;

  function escape(value) {
    return String(value ?? "").replace(
      /[&<>"']/g,
      (char) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[char],
    );
  }

  function price(value) {
    const number = Number(value);
    return Number.isFinite(number)
      ? number.toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })
      : "—";
  }

  function timestamp(value) {
    if (!value) return "—";
    return (
      new Date(value).toLocaleString("en-GB", {
        timeZone: "UTC",
        month: "short",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }) + " UTC"
    );
  }

  function timeLabel(value) {
    return new Date(value).toISOString().slice(11, 16);
  }

  function renderChart(target, candles) {
    if (!candles?.length) {
      target.innerHTML =
        '<div class="empty">No Binance candles returned for this window.</div>';
      return;
    }
    const width = 900;
    const height = 295;
    const left = 80;
    const right = 24;
    const top = 18;
    const priceHeight = 175;
    const volumeTop = 216;
    const volumeHeight = 40;
    const plotWidth = width - left - right;
    const prices = candles.flatMap((candle) => [
      Number(candle.high),
      Number(candle.low),
    ]);
    let min = Math.min(...prices);
    let max = Math.max(...prices);
    const pad = Math.max((max - min) * 0.12, max * 0.00015, 0.01);
    min -= pad;
    max += pad;
    const y = (value) =>
      top + ((max - Number(value)) / (max - min)) * priceHeight;
    const maxVolume = Math.max(
      ...candles.map((candle) => Number(candle.volume)),
      1,
    );
    const step = plotWidth / candles.length;
    const candleWidth = Math.min(48, Math.max(12, step * 0.42));
    const grid = [];
    for (let i = 0; i <= 4; i++) {
      const yy = top + (priceHeight * i) / 4;
      const value = max - ((max - min) * i) / 4;
      grid.push(
        `<line x1="${left}" y1="${yy}" x2="${width - right}" y2="${yy}" class="chart-gridline"/><text x="${left - 10}" y="${yy + 4}" text-anchor="end" class="chart-axis">${price(value)}</text>`,
      );
    }
    const marks = candles.map((candle, index) => {
      const x = left + step * (index + 0.5);
      const open = Number(candle.open);
      const close = Number(candle.close);
      const high = Number(candle.high);
      const low = Number(candle.low);
      const volume = Number(candle.volume);
      const color = close >= open ? "#37d39a" : "#ff7185";
      const bodyY = Math.min(y(open), y(close));
      const bodyHeight = Math.max(2, Math.abs(y(open) - y(close)));
      const volHeight = Math.max(1, (volume / maxVolume) * volumeHeight);
      return `<line x1="${x}" y1="${y(high)}" x2="${x}" y2="${y(low)}" stroke="${color}" stroke-width="2"/><rect x="${x - candleWidth / 2}" y="${bodyY}" width="${candleWidth}" height="${bodyHeight}" rx="1" fill="${color}"/><rect x="${x - candleWidth / 2}" y="${volumeTop + volumeHeight - volHeight}" width="${candleWidth}" height="${volHeight}" rx="1" fill="${color}" opacity=".52"/><text x="${x}" y="${height - 17}" text-anchor="middle" class="chart-axis">${timeLabel(candle.openTime)}</text>`;
    });
    target.innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true"><text x="${left}" y="${height - 1}" class="chart-axis">UTC · open time</text>${grid.join("")}<line x1="${left}" y1="${volumeTop - 7}" x2="${width - right}" y2="${volumeTop - 7}" class="chart-gridline"/>${marks.join("")}</svg>`;
  }

  function renderCandleValues(target, candles, interval) {
    if (!candles?.length) {
      target.innerHTML = "";
      return;
    }
    const rows = candles
      .map(
        (candle) =>
          `<tr><td>${escape(timeLabel(candle.openTime))}</td><td>${price(candle.open)}</td><td>${price(candle.high)}</td><td>${price(candle.low)}</td><td>${price(candle.close)}</td><td>${Number(candle.volume).toFixed(4)}</td></tr>`,
      )
      .join("");
    target.innerHTML = `<table><thead><tr><th>${interval} open · UTC</th><th>Open</th><th>High</th><th>Low</th><th>Close</th><th>Volume</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  function emptyTable(message, columns) {
    return `<table><thead><tr>${columns.map((column) => `<th>${escape(column)}</th>`).join("")}</tr></thead><tbody><tr><td colspan="${columns.length}">${escape(message)}</td></tr></tbody></table>`;
  }

  function renderOrders(orders) {
    const columns = [
      "Created",
      "Mode",
      "Snap",
      "Direction",
      "Conf.",
      "Amount",
      "Entry",
      "Return",
      "Result",
    ];
    if (!orders.length)
      return emptyTable("No orders for this 5-minute window.", columns);
    const rows = orders
      .map((order) => {
        const mode = Number(order.dry_run) === 1 ? "Dry-run" : "Live";
        const entry = order.entry_price_per_share
          ? Number(order.entry_price_per_share) / 1e18
          : null;
        return `<tr><td>${escape(timestamp(order.created_at))}</td><td><span class="mode ${mode === "Live" ? "live" : ""}">${mode}</span></td><td>${escape(order.snapshot_seconds)}s</td><td>${escape(order.direction)}</td><td>${(Number(order.confidence) * 100).toFixed(1)}%</td><td>${escape(order.order_amount_usdt)}</td><td>${entry === null ? "—" : price(entry)}</td><td>${order.expected_return == null ? "—" : `${(Number(order.expected_return) * 100).toFixed(2)}%`}</td><td>${escape(order.result_status || "OPEN")}</td></tr>`;
      })
      .join("");
    return `<table><thead><tr>${columns.map((column) => `<th>${column}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>`;
  }

  function renderSignals(signals) {
    const columns = [
      "Created",
      "Mode",
      "Snap",
      "Direction",
      "Conf.",
      "Outcome",
      "Reason",
    ];
    if (!signals.length)
      return emptyTable("No signals for this 5-minute window.", columns);
    const rows = signals
      .map((signal) => {
        const mode = Number(signal.dry_run) === 1 ? "Dry-run" : "Live";
        return `<tr><td>${escape(timestamp(signal.created_at))}</td><td><span class="mode ${mode === "Live" ? "live" : ""}">${mode}</span></td><td>${escape(signal.snapshot_seconds)}s</td><td>${escape(signal.direction)}</td><td>${signal.confidence == null ? "—" : `${(Number(signal.confidence) * 100).toFixed(1)}%`}</td><td>${escape(signal.outcome)}</td><td class="wrap">${escape(signal.reason || "—")}</td></tr>`;
      })
      .join("");
    return `<table><thead><tr>${columns.map((column) => `<th>${column}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>`;
  }

  function renderLogs(logs) {
    const columns = ["Time", "Mode", "Tag", "Message", "Data"];
    if (!logs.length)
      return emptyTable("No logs linked to this window.", columns);
    const rows = logs
      .map((entry) => {
        const mode =
          entry.dry_run == null
            ? "—"
            : Number(entry.dry_run) === 1
              ? "Dry-run"
              : "Live";
        let data = entry.data || "";
        try {
          data = JSON.stringify(JSON.parse(data), null, 2);
        } catch {}
        const dataCell = data
          ? `<details><summary>View data</summary><pre>${escape(data)}</pre></details>`
          : "—";
        return `<tr><td>${escape(timestamp(entry.created_at || entry.ts))}</td><td>${mode === "—" ? mode : `<span class="mode ${mode === "Live" ? "live" : ""}">${mode}</span>`}</td><td>${escape(entry.tag)}</td><td class="wrap">${escape(entry.message)}</td><td>${dataCell}</td></tr>`;
      })
      .join("");
    return `<table><thead><tr>${columns.map((column) => `<th>${column}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>`;
  }

  async function load() {
    if (loading) return;
    loading = true;
    windowStart = Math.floor(windowStart / WINDOW_MS) * WINDOW_MS;
    input.value = String(windowStart);
    status.textContent = `Loading UTC window ${new Date(windowStart).toISOString()}…`;
    try {
      const query = `window_start=${windowStart}`;
      const [candleResponse, contextResponse] = await Promise.all([
        fetch(`/api/candles?${query}`),
        fetch(`/api/candle-context?${query}`),
      ]);
      const [market, context] = await Promise.all([
        candleResponse.json(),
        contextResponse.json(),
      ]);
      if (!candleResponse.ok)
        throw new Error(
          market.error || `Binance HTTP ${candleResponse.status}`,
        );
      if (!contextResponse.ok)
        throw new Error(
          context.error || `Database HTTP ${contextResponse.status}`,
        );

      const oneMinute = market.candles1m || [];
      const fiveMinute = market.candle5m ? [market.candle5m] : [];
      renderChart(document.getElementById("one-minute-chart"), oneMinute);
      renderChart(document.getElementById("five-minute-chart"), fiveMinute);
      renderCandleValues(
        document.getElementById("one-minute-values"),
        oneMinute,
        "1m",
      );
      renderCandleValues(
        document.getElementById("five-minute-values"),
        fiveMinute,
        "5m",
      );
      document.getElementById("one-minute-state").textContent =
        `${oneMinute.length}/5 · ${windowStart + WINDOW_MS <= Date.now() ? "closed" : "forming"}`;
      document.getElementById("five-minute-state").textContent =
        fiveMinute.length
          ? windowStart + WINDOW_MS <= Date.now()
            ? "closed"
            : "forming"
          : "waiting";

      const orders = context.orders || [];
      const signals = context.signals || [];
      const logs = context.logs || [];
      document.getElementById("orders-table").innerHTML = renderOrders(orders);
      document.getElementById("signals-table").innerHTML =
        renderSignals(signals);
      document.getElementById("logs-table").innerHTML = renderLogs(logs);
      document.getElementById("record-counts").textContent =
        `Orders ${orders.length} · Signals ${signals.length} · Logs ${logs.length}`;
      status.textContent = `${new Date(windowStart).toISOString()} → ${new Date(windowStart + WINDOW_MS).toISOString()} UTC · ${oneMinute.length} 1m candles · refreshed ${new Date().toISOString()}`;
    } catch (error) {
      status.textContent =
        error instanceof Error ? error.message : String(error);
    } finally {
      loading = false;
    }
  }

  document.getElementById("window-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const selected = Number(input.value);
    if (!Number.isSafeInteger(selected) || selected <= 0) {
      status.textContent = "Enter a valid UTC Unix timestamp in milliseconds.";
      return;
    }
    windowStart = selected;
    followCurrent = false;
    load();
  });

  document.getElementById("current-window").addEventListener("click", () => {
    followCurrent = true;
    windowStart = Math.floor(Date.now() / WINDOW_MS) * WINDOW_MS;
    load();
  });

  windowStart = Math.floor(Date.now() / WINDOW_MS) * WINDOW_MS;
  load();
  setInterval(() => {
    if (!followCurrent) return;
    const current = Math.floor(Date.now() / WINDOW_MS) * WINDOW_MS;
    if (current !== windowStart) windowStart = current;
    load();
  }, 5_000);
})();
