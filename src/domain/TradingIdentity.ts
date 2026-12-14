export type ExecutionMode = "dry_run" | "live";

export class TradingIdentity {
	readonly mode: ExecutionMode;
	readonly symbol: string;
	readonly interval: string;
	readonly windowStart: number; // Unix timestamp in seconds
	readonly candleOpenTs: number; // Unix timestamp in milliseconds

	constructor(params: {
		mode: ExecutionMode;
		symbol: string;
		interval: string;
		candleOpenTs: number;
	}) {
		this.mode = params.mode;
		this.symbol = params.symbol.toUpperCase();
		this.interval = params.interval.toLowerCase();
		this.candleOpenTs = params.candleOpenTs;
		this.windowStart = Math.floor(params.candleOpenTs / 1000);
	}

	get dryRun(): boolean {
		return this.mode === "dry_run";
	}

	/** Canonical window key: mode + symbol + interval + windowStart (seconds). */
	get key(): string {
		return `${this.mode}:${this.symbol}:${this.interval}:${this.windowStart}`;
	}

	/** Log reference preserved as candle_open_ts string for dashboard modal queries. */
	get logRef(): string {
		return String(this.candleOpenTs);
	}

	static modeFromDryRun(dryRun: boolean): ExecutionMode {
		return dryRun ? "dry_run" : "live";
	}
}
