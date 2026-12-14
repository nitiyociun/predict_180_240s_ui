import { type UTBotOptions, UtBotCalculator } from "./UtBotCalculator";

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

export class BinanceUtBotStream {
	private readonly bot: UtBotCalculator;
	private cur: Candle | null = null;
	private lastClosed: { time: number; close: number } | null = null;
	private latest: SignalEvent | null = null;
	private current: Signal = "NONE";
	private lastPrice: number | null = null;
	private lastTradeAt: number | null = null;
	private partialUntil = 0;
	private isReady = false;
	private isConnected = false;
	private syncing = true;
	private stopped = false;
	private backoff = 1_000;
	private ws: WebSocket | null = null;
	private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
	private closeTimer: ReturnType<typeof setInterval> | undefined;
	private readonly buffer: Array<{ t: number; p: number }> = [];
	private resolveReady!: () => void;
	private readonly readyPromise: Promise<void>;

	constructor(opts: UTBotOptions = {}) {
		this.bot = new UtBotCalculator(opts);
		this.readyPromise = new Promise<void>((r) => {
			this.resolveReady = r;
		});
	}

	start(): void {
		this.stopped = false;
		this.closeTimer = setInterval(() => {
			if (
				!this.syncing &&
				this.cur &&
				Date.now() >= this.cur.time + MIN + CLOSE_GRACE_MS
			) {
				this.closeBar();
			}
		}, 250);
		this.connect();
	}

	getSignal(): UtSignalState {
		return {
			ready: this.isReady,
			connected: this.isConnected,
			signal: this.latest?.type ?? "NONE",
			latest: this.latest ? { ...this.latest } : null,
			current: this.current,
			partialCandle: Date.now() < this.partialUntil,
			lastPrice: this.lastPrice,
			lastTradeAt: this.lastTradeAt,
		};
	}

	ready(): Promise<void> {
		return this.readyPromise;
	}

	stop(): void {
		this.stopped = true;
		if (this.closeTimer) {
			clearInterval(this.closeTimer);
			this.closeTimer = undefined;
		}
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = undefined;
		}
		this.ws?.close();
		this.ws = null;
	}

	private logErr(msg: string): void {
		console.error(`[binance-ut ${new Date().toISOString()}] ${msg}`);
	}

	private commitBar(c: Candle): void {
		const ev = this.bot.commit(c);
		this.lastClosed = { time: c.time, close: c.close };
		const sig = ev.buy ? "BUY" : ev.sell ? "SELL" : null;

		if (this.latest && this.latest.candleTime === c.time) {
			if (sig && sig === this.latest.type) this.latest.confirmed = true;
		} else if (sig) {
			this.latest = {
				type: sig,
				candleTime: c.time,
				at: c.time + MIN,
				price: c.close,
				confirmed: true,
			};
		}
	}

	private closeBar(): void {
		if (!this.cur) return;
		const c = this.cur;
		this.cur = null;
		this.commitBar(c);
		this.current = "NONE";
	}

	private openBar(m: number, p: number): Candle {
		if (this.lastClosed) {
			const px = this.lastClosed.close;
			for (let f = this.lastClosed.time + MIN; f < m; f += MIN) {
				this.commitBar({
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

	private onTrade(t: number, p: number): void {
		const m = Math.floor(t / MIN) * MIN;
		if (this.lastClosed && m <= this.lastClosed.time) return;
		if (this.cur && m < this.cur.time) return;
		if (this.cur && m !== this.cur.time) this.closeBar();
		if (!this.cur) this.cur = this.openBar(m, p);

		const c = this.cur;
		c.high = Math.max(c.high, p);
		c.low = Math.min(c.low, p);
		c.close = p;
		this.lastPrice = p;
		this.lastTradeAt = t;

		const ev = this.bot.evaluate(c);
		const sig = ev.buy ? "BUY" : ev.sell ? "SELL" : null;
		this.current = sig ?? "NONE";

		if (sig && !(this.latest && this.latest.candleTime === c.time)) {
			this.latest = {
				type: sig,
				candleTime: c.time,
				at: t,
				price: p,
				confirmed: false,
			};
		}
	}

	private async sync(): Promise<void> {
		this.syncing = true;
		this.cur = null;
		this.current = "NONE";
		this.partialUntil = currentMinute() + MIN;

		const from = this.lastClosed
			? this.lastClosed.time + MIN
			: currentMinute() - WARMUP * MIN;

		try {
			for (const c of await fetchClosedFrom(from)) this.commitBar(c);
		} catch (err) {
			this.logErr(
				`sync failed, reconnecting: ${err instanceof Error ? err.message : String(err)}`,
			);
			this.buffer.length = 0;
			this.scheduleReconnect();
			this.ws?.close();
			return;
		}

		this.syncing = false;
		if (!this.isReady) {
			this.isReady = true;
			this.resolveReady();
			this.logErr("ready");
		}
		for (const tr of this.buffer.splice(0)) this.onTrade(tr.t, tr.p);
	}

	private scheduleReconnect(): void {
		if (this.stopped || this.reconnectTimer) return;
		this.reconnectTimer = setTimeout(() => this.connect(), this.backoff);
		this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
	}

	private connect(): void {
		this.reconnectTimer = undefined;
		if (this.stopped) return;

		const sock = new WebSocket(WS_URL);
		this.ws = sock;

		sock.onopen = () => {
			this.isConnected = true;
			this.backoff = 1_000;
			void this.sync();
		};

		sock.onmessage = (e) => {
			const d = JSON.parse(e.data as string) as { T: number; p: string };
			if (this.syncing) this.buffer.push({ t: d.T, p: +d.p });
			else this.onTrade(d.T, +d.p);
		};

		sock.onclose = () => {
			if (this.ws === sock) {
				this.ws = null;
				this.isConnected = false;
			}
			if (!this.stopped) {
				this.logErr("WebSocket closed, reconnecting");
				this.scheduleReconnect();
			}
		};
	}
}
