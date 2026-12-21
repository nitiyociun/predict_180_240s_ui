import type { AppConfig } from "../config/AppConfig";
import type { Direction } from "../domain/types";
import type { CloseResult, ExecutorRegistry } from "../execution/TradeExecutor";
import type {
	Signal,
	UtSignalState,
} from "../indicators/ut-bot/BinanceUtBotStream";
import type { UtBotService } from "../indicators/ut-bot/UtBotService";
import type { ApiCacheService } from "../infrastructure/cache/ApiCacheService";
import type { IOrderRepository } from "../infrastructure/db/interfaces";
import type { AppLogger } from "../infrastructure/logging/AppLogger";

export interface ExitMonitorJob {
	recordId: string;
	dryRun: boolean;
	direction: Direction;
	sharesBought: string;
	amountUsdt: string;
	buyFeeUsdt: number;
	marketId: string | number;
	candleOpenTs: number;
	candleOpenPrice: number | null;
	signalPriceBtc: number | null;
	marketEndsAt: string;
}

export interface Candle5CheckInput {
	direction: Direction;
	candleOpenTs: number;
	nowMs: number;
	monitorStartedAtMs: number;
	state: UtSignalState;
	initialSignalAtEntry: Signal;
}

export interface Candle5ReversalMatch {
	utSignal: "BUY" | "SELL";
	candleTime: number;
	signalPrice: number | null;
	btcPrice: number;
	confirmed: boolean;
}

export const POLL_INTERVAL_MS = 1_000;
export const WINDOW_MS = 5 * 60_000;
export const CANDLE5_OFFSET_MS = 4 * 60_000;
export const RETRY_DELAYS_MS = [1_000, 2_000, 4_000];

export function computeExitLevel(
	direction: Direction,
	O: number,
	S: number,
	k: number,
): number | null {
	if (!Number.isFinite(O) || !Number.isFinite(S) || !Number.isFinite(k)) {
		return null;
	}
	if (O === S) return null;
	const delta = k * Math.abs(S - O);
	return direction === "UP" ? O - delta : O + delta;
}

export function levelHit(
	direction: Direction,
	exitLevel: number,
	btcPrice: number,
): boolean {
	return direction === "UP" ? btcPrice <= exitLevel : btcPrice >= exitLevel;
}

export function isOppositeUtSignal(
	direction: Direction,
	sig: Signal,
): sig is "BUY" | "SELL" {
	return (
		(direction === "UP" && sig === "SELL") ||
		(direction === "DOWN" && sig === "BUY")
	);
}

export function detectCandle5Reversal(
	input: Candle5CheckInput,
): Candle5ReversalMatch | null {
	const {
		direction,
		candleOpenTs,
		nowMs,
		monitorStartedAtMs,
		state,
		initialSignalAtEntry,
	} = input;
	const candle5Start = candleOpenTs + CANDLE5_OFFSET_MS;
	const windowEnd = candleOpenTs + WINDOW_MS;

	if (nowMs < candle5Start || nowMs >= windowEnd) return null;
	if (state.lastPrice === null) return null;

	if (
		state.latest !== null &&
		isOppositeUtSignal(direction, state.latest.type) &&
		state.latest.candleTime >= candle5Start &&
		state.latest.candleTime < windowEnd &&
		state.latest.at >= monitorStartedAtMs
	) {
		return {
			utSignal: state.latest.type,
			candleTime: state.latest.candleTime,
			signalPrice: state.latest.price,
			btcPrice: state.lastPrice,
			confirmed: state.latest.confirmed,
		};
	}

	if (
		isOppositeUtSignal(direction, state.current) &&
		state.current !== initialSignalAtEntry &&
		(state.lastTradeAt ?? 0) >= monitorStartedAtMs
	) {
		return {
			utSignal: state.current,
			candleTime: candle5Start,
			signalPrice: state.lastPrice,
			btcPrice: state.lastPrice,
			confirmed: false,
		};
	}

	return null;
}

export async function withCloseRetry<T>(
	fn: () => Promise<T>,
	onRetry: (attempt: number, delayMs: number, err: unknown) => void,
	sleep: (ms: number) => Promise<void> = (ms) =>
		new Promise((r) => setTimeout(r, ms)),
): Promise<T> {
	let lastErr: unknown;
	for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
		try {
			return await fn();
		} catch (err) {
			lastErr = err;
			const delay = RETRY_DELAYS_MS[attempt];
			if (delay === undefined) break;
			onRetry(attempt, delay, err);
			await sleep(delay);
		}
	}
	throw lastErr;
}

export class ExitMonitorService {
	constructor(
		private readonly config: AppConfig,
		private readonly utBot: UtBotService,
		private readonly executors: ExecutorRegistry,
		private readonly orderRepo: IOrderRepository,
		private readonly logger: AppLogger,
		private readonly apiCache?: ApiCacheService,
	) {}

	async closeWithRetry(job: {
		recordId: string;
		dryRun: boolean;
		direction: Direction;
		sharesBought: string;
		marketId: string | number;
		candleOpenTs: number;
	}): Promise<CloseResult> {
		const executor = this.executors.forDryRun(job.dryRun);
		return withCloseRetry(
			() =>
				executor.executeSell({
					recordId: job.recordId,
					direction: job.direction,
					sharesBought: job.sharesBought,
					marketId: job.marketId,
					candleOpenTs: job.candleOpenTs,
				}),
			(attempt, delay, err) => {
				this.logger.log(
					"EXIT",
					`Close attempt ${attempt + 1} failed — retrying in ${delay}ms`,
					{
						recordId: job.recordId,
						candle_open_ts: job.candleOpenTs,
						marketId: job.marketId,
						error: err instanceof Error ? err.message : String(err),
					},
				);
			},
		);
	}

	schedule(job: ExitMonitorJob): void {
		if (!this.config.exitEnabled) return;

		const { recordId, direction, candleOpenPrice, signalPriceBtc } = job;
		const k = this.config.exitK;
		const marketCloseMs = new Date(job.marketEndsAt).getTime();
		const monitorStartedAtMs = Date.now();
		let initialSignalAtEntry: Signal = this.utBot.getState()?.current ?? "NONE";

		let exitLevel: number | null = null;
		if (candleOpenPrice !== null && signalPriceBtc !== null) {
			exitLevel = computeExitLevel(
				direction,
				candleOpenPrice,
				signalPriceBtc,
				k,
			);
			if (exitLevel === null) {
				this.logger.withLogRef(
					job.candleOpenTs,
					() =>
						this.logger.warn(
							"EXIT",
							"Exit level undefined (O === S) — skipping price-level exit rule",
							{
								status: "PENDING",
								recordId,
								O: candleOpenPrice,
								S: signalPriceBtc,
								direction,
								k,
							},
						),
					job.dryRun,
				);
			} else {
				const computedExitLevel = exitLevel;
				this.logger.withLogRef(
					job.candleOpenTs,
					() =>
						this.logger.log("EXIT", "Exit monitor started", {
							status: "PENDING",
							recordId,
							dryRun: job.dryRun,
							direction,
							O: candleOpenPrice,
							S: signalPriceBtc,
							k,
							exitLevel: Number(computedExitLevel.toFixed(2)),
							marketEndsAt: job.marketEndsAt,
						}),
					job.dryRun,
				);
			}
		} else {
			this.logger.withLogRef(
				job.candleOpenTs,
				() =>
					this.logger.log(
						"EXIT",
						"Exit monitor started — no price exit level (missing O or S); candle-5 reversal active",
						{
							status: "PENDING",
							recordId,
							dryRun: job.dryRun,
							direction,
							O: candleOpenPrice,
							S: signalPriceBtc,
						},
					),
				job.dryRun,
			);
		}

		let stopped = false;

		const triggerExit = async (
			reason: "LEVEL_HIT" | "CANDLE5_REVERSAL",
			btcPrice: number,
		): Promise<void> => {
			stopped = true;
			await this.logger.withLogRef(
				job.candleOpenTs,
				async () => {
					this.logger.log("EXIT", `Exit triggered — ${reason}`, {
						recordId,
						dryRun: job.dryRun,
						direction,
						reason,
						btcPrice,
						exitLevel,
					});

					try {
						const closeResult = await this.closeWithRetry(job);

						const buyCost = Number(job.amountUsdt);
						const totalFee = job.buyFeeUsdt + closeResult.sellFeeUsdt;
						const grossPayout = closeResult.netProceedsUsdt;
						const netPnl = grossPayout - buyCost;
						const roiPct = buyCost > 0 ? (netPnl / buyCost) * 100 : 0;

						await this.orderRepo.settleOrder(
							recordId,
							"EXITED",
							reason,
							grossPayout.toFixed(6),
							totalFee.toFixed(6),
							netPnl.toFixed(6),
							roiPct.toFixed(4),
						);
						this.apiCache?.invalidateTrades(job.dryRun);

						this.logger.log("EXIT", "Position closed & settled", {
							status: "EXITED",
							recordId,
							dryRun: closeResult.dryRun,
							reason,
							btcPrice,
							shareSellPrice: Number(closeResult.shareSellPrice.toFixed(6)),
							exitOrderId: closeResult.orderId,
							exitOrderHash: closeResult.orderHash,
							netProceedsUsdt: Number(grossPayout.toFixed(6)),
							netPnl: Number(netPnl.toFixed(6)),
							roiPct: `${roiPct.toFixed(2)}%`,
							exitAt: new Date().toISOString(),
						});
					} catch (err) {
						const msg = err instanceof Error ? err.message : String(err);
						this.logger.error(
							"EXIT",
							"All close retries failed — EXIT_FAILED (manual intervention required)",
							{
								status: "EXIT_FAILED",
								recordId,
								direction,
								reason,
								btcPrice,
								error: msg,
								exitAt: new Date().toISOString(),
							},
						);
					}
				},
				job.dryRun,
			);
		};

		const timer = setInterval(async () => {
			if (stopped) {
				clearInterval(timer);
				return;
			}

			const now = Date.now();

			if (now >= marketCloseMs) {
				stopped = true;
				clearInterval(timer);
				await this.logger.withLogRef(
					job.candleOpenTs,
					async () => {
						this.logger.log("EXIT", "Market closed — exit monitor stopped", {
							status: "SKIPPED",
							recordId,
							reason: "MARKET_CLOSED",
							exitAt: new Date().toISOString(),
						});
					},
					job.dryRun,
				);
				return;
			}

			const state = this.utBot.getState();
			if (!state) return;

			if (state.current === "NONE" || state.current !== initialSignalAtEntry) {
				initialSignalAtEntry = "NONE";
			}

			const btcPrice = state.lastPrice;
			if (btcPrice === null) return;

			const reversal = this.config.exitCandle5ReversalEnabled
				? detectCandle5Reversal({
						direction,
						candleOpenTs: job.candleOpenTs,
						nowMs: now,
						monitorStartedAtMs,
						state,
						initialSignalAtEntry,
					})
				: null;

			if (reversal) {
				clearInterval(timer);
				await this.logger.withLogRef(
					job.candleOpenTs,
					async () => {
						this.logger.log(
							"EXIT",
							"Candle-5 reversal override — closing immediately",
							{
								decision: "CANDLE5_REVERSAL_EXIT",
								recordId,
								direction,
								candleNumber: 5,
								windowOpenIso: new Date(job.candleOpenTs).toISOString(),
								candleTime: new Date(reversal.candleTime).toISOString(),
								utSignal: reversal.utSignal,
								confirmed: reversal.confirmed,
								signalPrice: reversal.signalPrice,
								btcPrice: reversal.btcPrice,
							},
						);
					},
					job.dryRun,
				);
				await triggerExit("CANDLE5_REVERSAL", reversal.btcPrice);
				return;
			}

			if (exitLevel !== null && levelHit(direction, exitLevel, btcPrice)) {
				clearInterval(timer);
				await triggerExit("LEVEL_HIT", btcPrice);
			}
		}, POLL_INTERVAL_MS);

		const safetyMs = marketCloseMs - Date.now() + 30_000;
		if (safetyMs > 0) {
			setTimeout(() => {
				if (!stopped) {
					stopped = true;
					clearInterval(timer);
				}
			}, safetyMs);
		}
	}

	async resumePending(
		skip: (id: string, dryRun: boolean) => boolean | Promise<boolean> = () =>
			false,
	): Promise<void> {
		if (!this.config.exitEnabled) return;
		const rows = await this.orderRepo.getPendingExitMonitors();
		for (const r of rows) {
			if (await skip(r.id, r.dry_run === 1)) continue;
			this.schedule({
				recordId: r.id,
				dryRun: r.dry_run === 1,
				direction: r.direction as Direction,
				sharesBought: r.shares_bought,
				amountUsdt: r.order_amount_usdt,
				buyFeeUsdt: Number(r.fee_usdt ?? 0),
				marketId: r.market_id,
				candleOpenTs: r.candle_open_ts,
				candleOpenPrice: r.candle_open_price,
				signalPriceBtc: r.signal_price_btc,
				marketEndsAt: r.market_ends_at,
			});
		}
		if (rows.length) {
			this.logger.log("EXIT", `Resumed ${rows.length} exit monitor(s)`);
		}
	}
}
