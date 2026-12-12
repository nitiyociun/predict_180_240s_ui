import { config } from "../../lib/config.ts";
import {
	type BinanceUtBot,
	type Signal,
	startBinanceUtBot,
	type UtSignalState,
} from "./binance-ut.ts";

export type UtDirection = "UP" | "DOWN";

export interface UtCheckResult {
	aligned: boolean;
	reason: string;
	signal: Signal;
	state: UtSignalState | null;
	signalPrice: number | null;
}

const MAX_AGE_MS = config.utBotMaxAgeMin * 60_000;

let _bot: BinanceUtBot | null = null;

function notAligned(
	reason: string,
	state: UtSignalState | null,
): UtCheckResult {
	return { aligned: false, reason, signal: "NONE", state, signalPrice: null };
}

function aligned(
	reason: string,
	signal: Signal,
	state: UtSignalState | null,
): UtCheckResult {
	return { aligned: true, reason, signal, state, signalPrice: null };
}

function unavailable(
	reason: string,
	state: UtSignalState | null,
): UtCheckResult {
	return config.utBotFailOpen
		? aligned(`${reason}, fail-open, gate skipped`, "NONE", state)
		: notAligned(`${reason}, fail-closed, order blocked`, state);
}

export const utBot = {
	start(): void {
		if (!config.utBotEnabled || _bot) return;
		_bot = startBinanceUtBot({
			keyValue: config.utBotKeyValue,
			atrPeriod: config.utBotAtrPeriod,
		});
	},

	check(direction: UtDirection): UtCheckResult {
		if (!config.utBotEnabled) {
			return aligned("UT Bot disabled", "NONE", null);
		}
		if (!_bot) {
			return unavailable("UT Bot not started", null);
		}

		const state = _bot.getSignal();

		if (!state.ready) return unavailable("UT Bot warming up", state);
		if (!state.connected) return unavailable("UT Bot reconnecting", state);
		if (state.partialCandle) return unavailable("UT Bot partial candle", state);

		const fresh =
			state.latest !== null && Date.now() - state.latest.at <= MAX_AGE_MS
				? state.latest.type
				: "NONE";
		const sig: Signal = state.current !== "NONE" ? state.current : fresh;

		if (sig === "NONE") {
			return notAligned(
				`UT Bot: no signal within the last ${config.utBotMaxAgeMin} min`,
				state,
			);
		}

		const matches =
			(sig === "BUY" && direction === "UP") ||
			(sig === "SELL" && direction === "DOWN");

		if (matches) {
			return aligned(`UT Bot: ${sig} matches ${direction}`, sig, state);
		}

		// Opposing signal — capture the price at which it fired.
		// state.current comes from onTrade (live candle); state.latest.price
		// is the trade price that first triggered it this candle.
		const signalPrice = state.latest?.price ?? null;

		return {
			aligned: false,
			reason: `UT Bot: signal is ${sig} but webhook direction is ${direction}`,
			signal: sig,
			state,
			signalPrice,
		};
	},

	getState(): UtSignalState | null {
		return _bot?.getSignal() ?? null;
	},

	stop(): void {
		_bot?.stop();
		_bot = null;
	},
};
