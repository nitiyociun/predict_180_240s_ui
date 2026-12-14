import type { AppConfig } from "../../config/AppConfig";
import {
	BinanceUtBotStream,
	type Signal,
	type UtSignalState,
} from "./BinanceUtBotStream";

export type UtDirection = "UP" | "DOWN";

export interface UtCheckResult {
	aligned: boolean;
	reason: string;
	signal: Signal;
	state: UtSignalState | null;
	signalPrice: number | null;
}

export class UtBotService {
	private stream: BinanceUtBotStream | null = null;
	private readonly maxAgeMs: number;

	constructor(private readonly config: AppConfig) {
		this.maxAgeMs = config.utBotMaxAgeMin * 60_000;
	}

	start(): void {
		if ((!this.config.utBotEnabled && !this.config.exitEnabled) || this.stream)
			return;
		this.stream = new BinanceUtBotStream({
			keyValue: this.config.utBotKeyValue,
			atrPeriod: this.config.utBotAtrPeriod,
		});
		this.stream.start();
	}

	stop(): void {
		this.stream?.stop();
		this.stream = null;
	}

	getState(): UtSignalState | null {
		return this.stream?.getSignal() ?? null;
	}

	check(direction: UtDirection): UtCheckResult {
		if (!this.config.utBotEnabled) {
			return this.aligned("UT Bot disabled", "NONE", null);
		}
		if (!this.stream) {
			return this.unavailable("UT Bot not started", null);
		}

		const state = this.stream.getSignal();

		if (!state.ready) return this.unavailable("UT Bot warming up", state);
		if (!state.connected) return this.unavailable("UT Bot reconnecting", state);
		if (state.partialCandle)
			return this.unavailable("UT Bot partial candle", state);

		const fresh =
			state.latest !== null && Date.now() - state.latest.at <= this.maxAgeMs
				? state.latest.type
				: "NONE";
		const sig: Signal = state.current !== "NONE" ? state.current : fresh;

		if (sig === "NONE") {
			return this.notAligned(
				`UT Bot: no signal within the last ${this.config.utBotMaxAgeMin} min`,
				state,
			);
		}

		const matches =
			(sig === "BUY" && direction === "UP") ||
			(sig === "SELL" && direction === "DOWN");

		if (matches) {
			return this.aligned(`UT Bot: ${sig} matches ${direction}`, sig, state);
		}

		const signalPrice = state.latest?.price ?? null;
		return {
			aligned: false,
			reason: `UT Bot: signal is ${sig} but webhook direction is ${direction}`,
			signal: sig,
			state,
			signalPrice,
		};
	}

	private notAligned(
		reason: string,
		state: UtSignalState | null,
	): UtCheckResult {
		return {
			aligned: false,
			reason,
			signal: "NONE",
			state,
			signalPrice: null,
		};
	}

	private aligned(
		reason: string,
		signal: Signal,
		state: UtSignalState | null,
	): UtCheckResult {
		return { aligned: true, reason, signal, state, signalPrice: null };
	}

	private unavailable(
		reason: string,
		state: UtSignalState | null,
	): UtCheckResult {
		return this.config.utBotFailOpen
			? this.aligned(`${reason}, fail-open, gate skipped`, "NONE", state)
			: this.notAligned(`${reason}, fail-closed, order blocked`, state);
	}
}
