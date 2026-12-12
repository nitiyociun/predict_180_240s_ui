import { UTBot, type UTBotOptions } from "./utbot.ts";

const MIN = 60_000;
const WARMUP = 300;
const CLOSE_GRACE_MS = 1_000;
const WS_URL = "wss://stream.binance.com:9443/ws/btcusdt@aggTrade";
const REST_URL = "https://api.binance.com/api/v3/klines";
const MAX_BACKOFF_MS = 30_000;

export type Signal = "BUY" | "SELL" | "NONE";

export interface SignalEvent {
	type: "BUY" | "SELL";
	candleTime: number;
	at: number;
	price: number;
	confirmed: boolean;
}

export interface UtSignalState {
	ready: boolean;
	connected: boolean;
	signal: Signal;
	latest: SignalEvent | null;
	current: Signal;
	partialCandle: boolean;
	lastPrice: number | null;
	lastTradeAt: number | null;
}

export interface BinanceUtBot {
	getSignal(): UtSignalState;
	ready(): Promise<void>;
	stop(): void;
}

interface Candle {
	time: number;
	open: number;
	high: number;
	low: number;
	close: number;
	volume: number;
}

const currentMinute = (): number => Math.floor(Date.now() / MIN) * MIN;

async function fetchClosedFrom(from: number): Promise<Candle[]> {
	const cur = currentMinute();
	if (from >= cur) return [];
	const limit = Math.min(1000, Math.ceil((cur - from) / MIN));
	const res = await fetch(
		`${REST_URL}?symbol=BTCUSDT&interval=1m&startTime=${from}&limit=${limit}`,
	);
	if (!res.ok) throw new Error(`Binance REST HTTP ${res.status}`);
	const rows = (await res.json()) as unknown[][];
	return rows
		.map((r) => ({
			time: Number(r[0]),
			open: Number(r[1]),
			high: Number(r[2]),
			low: Number(r[3]),
			close: Number(r[4]),
			volume: Number(r[5]),
		}))
		.filter((c) => c.time < cur);
}

export function startBinanceUtBot(opts: UTBotOptions = {}): BinanceUtBot {
	const bot = new UTBot(opts);

	let cur: Candle | null = null;
	let lastClosed: { time: number; close: number } | null = null;
	let latest: SignalEvent | null = null;
	let current: Signal = "NONE";
	let lastPrice: number | null = null;
	let lastTradeAt: number | null = null;
	let partialUntil = 0;
	let isReady = false;
	let isConnected = false;
	let syncing = true;
	let stopped = false;
	let backoff = 1_000;
	let ws: WebSocket | null = null;
	let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
	const buffer: Array<{ t: number; p: number }> = [];

	let resolveReady!: () => void;
	const readyPromise = new Promise<void>((r) => (resolveReady = r));

	const logErr = (msg: string): void =>
		console.error(`[binance-ut ${new Date().toISOString()}] ${msg}`);

	function commitBar(c: Candle): void {
		const ev = bot.commit(c);
		lastClosed = { time: c.time, close: c.close };
		const sig = ev.buy ? "BUY" : ev.sell ? "SELL" : null;

		if (latest && latest.candleTime === c.time) {
			if (sig && sig === latest.type) latest.confirmed = true;
		} else if (sig) {
			latest = {
				type: sig,
				candleTime: c.time,
				at: c.time + MIN,
				price: c.close,
				confirmed: true,
			};
		}
	}

	function closeBar(): void {
		if (!cur) return;
		const c = cur;
		cur = null;
		commitBar(c);
		current = "NONE";
	}

	function openBar(m: number, p: number): Candle {
		if (lastClosed) {
			const px = lastClosed.close;
			for (let f = lastClosed.time + MIN; f < m; f += MIN) {
				commitBar({
					time: f,
					open: px,
					high: px,
					low: px,
					close: px,
					volume: 0,
				});
			}
		}
		return { time: m, open: p, high: p, low: p, close: p, volume: 0 };
	}

	function onTrade(t: number, p: number): void {
		const m = Math.floor(t / MIN) * MIN;
		if (lastClosed && m <= lastClosed.time) return;
		if (cur && m < cur.time) return;
		if (cur && m !== cur.time) closeBar();
		if (!cur) cur = openBar(m, p);

		const c = cur;
		c.high = Math.max(c.high, p);
		c.low = Math.min(c.low, p);
		c.close = p;
		lastPrice = p;
		lastTradeAt = t;

		const ev = bot.evaluate(c);
		const sig = ev.buy ? "BUY" : ev.sell ? "SELL" : null;
		current = sig ?? "NONE";

		if (sig && !(latest && latest.candleTime === c.time)) {
			latest = {
				type: sig,
				candleTime: c.time,
				at: t,
				price: p,
				confirmed: false,
			};
		}
	}

	async function sync(): Promise<void> {
		syncing = true;
		cur = null;
		current = "NONE";
		partialUntil = currentMinute() + MIN;

		const from = lastClosed
			? lastClosed.time + MIN
			: currentMinute() - WARMUP * MIN;

		try {
			for (const c of await fetchClosedFrom(from)) commitBar(c);
		} catch (err) {
			logErr(
				`sync failed, reconnecting: ${err instanceof Error ? err.message : String(err)}`,
			);
			buffer.length = 0;
			scheduleReconnect();
			ws?.close();
			return;
		}

		syncing = false;
		if (!isReady) {
			isReady = true;
			resolveReady();
			logErr("ready");
		}
		for (const tr of buffer.splice(0)) onTrade(tr.t, tr.p);
	}

	function scheduleReconnect(): void {
		if (stopped || reconnectTimer) return;
		reconnectTimer = setTimeout(connect, backoff);
		backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
	}

	function connect(): void {
		reconnectTimer = undefined;
		if (stopped) return;

		const sock = new WebSocket(WS_URL);
		ws = sock;

		sock.onopen = () => {
			isConnected = true;
			backoff = 1_000;
			void sync();
		};

		sock.onmessage = (e) => {
			const d = JSON.parse(e.data as string) as { T: number; p: string };
			if (syncing) buffer.push({ t: d.T, p: +d.p });
			else onTrade(d.T, +d.p);
		};

		sock.onclose = () => {
			if (ws === sock) {
				ws = null;
				isConnected = false;
			}
			if (!stopped) {
				logErr("WebSocket closed, reconnecting");
				scheduleReconnect();
			}
		};
	}

	const timer = setInterval(() => {
		if (!syncing && cur && Date.now() >= cur.time + MIN + CLOSE_GRACE_MS)
			closeBar();
	}, 250);

	connect();

	return {
		getSignal(): UtSignalState {
			return {
				ready: isReady,
				connected: isConnected,
				signal: latest?.type ?? "NONE",
				latest: latest ? { ...latest } : null,
				current,
				partialCandle: Date.now() < partialUntil,
				lastPrice,
				lastTradeAt,
			};
		},
		ready: () => readyPromise,
		stop() {
			stopped = true;
			clearInterval(timer);
			if (reconnectTimer) clearTimeout(reconnectTimer);
			ws?.close();
			ws = null;
		},
	};
}
