import type {
	Direction,
	MarketResolution,
	PredictMatch,
} from "../domain/types";
import type { ApiCacheService } from "../infrastructure/cache/ApiCacheService";
import type {
	IOrderRepository,
	ISignalRepository,
} from "../infrastructure/db/interfaces";
import type { AppLogger } from "../infrastructure/logging/AppLogger";
import type { PredictApiClient } from "../infrastructure/predict/PredictApiClient";

export interface SettlementJob {
	recordId: string;
	candleOpenTs: number;
	dryRun: boolean;
	orderHash: string;
	marketId: string | number;
	direction: Direction;
	sharesBought: string;
	feeUsdt: number;
	feeRateBps: number;
	expectedPrice: number;
	amountUsdt: string;
	endsAt: string;
}

interface ActualFillResult {
	cost: number;
	price: number;
	netShares: number;
	feeUsdt: number;
	txHash: string | null;
	slippagePct: number;
	matchJson: string;
}

const RESOLVE_MAX_ATTEMPTS = 20;
const RESOLVE_RETRY_MS = 30_000;
const SETTLE_DELAY_MS = 15_000;
const MATCH_PAGES = 3;

function didWin(direction: Direction, wonName: string): boolean {
	const n = wonName.toUpperCase();
	return direction === "UP"
		? n === "UP" || n === "YES"
		: n === "DOWN" || n === "NO";
}

export class SettlementService {
	private sweeping = false;
	private shadowTimer: ReturnType<typeof setInterval> | null = null;

	constructor(
		private readonly orderRepo: IOrderRepository,
		private readonly signalRepo: ISignalRepository,
		private readonly predictApi: PredictApiClient,
		private readonly logger: AppLogger,
		private readonly apiCache?: ApiCacheService,
	) {}

	schedule(job: SettlementJob): void {
		const msUntilClose = Math.max(
			0,
			new Date(job.endsAt).getTime() - Date.now(),
		);
		setTimeout(
			() => this.resolveAndSettle(job),
			msUntilClose + SETTLE_DELAY_MS,
		);
	}

	async resumePending(): Promise<void> {
		const rows = await this.orderRepo.getPendingSettlements();
		for (const r of rows) {
			let feeRateBps = 0;
			try {
				feeRateBps = Number(JSON.parse(r.config_json ?? "{}").feeRateBps ?? 0);
			} catch {
				// older rows have no config snapshot
			}
			this.schedule({
				recordId: r.id,
				candleOpenTs: r.candle_open_ts,
				dryRun: r.dry_run === 1,
				orderHash: r.order_hash,
				marketId: r.market_id,
				direction: r.direction as Direction,
				sharesBought: r.shares_bought,
				feeUsdt: Number(r.fee_usdt ?? 0),
				feeRateBps,
				expectedPrice: Number(r.entry_price_per_share ?? 0) / 1e18,
				amountUsdt: r.order_amount_usdt,
				endsAt: r.market_ends_at,
			});
		}
		if (rows.length) {
			this.logger.log("SETTLE", `Resumed ${rows.length} pending settlement(s)`);
		}
	}

	startShadowSweeper(): void {
		this.shadowTimer = setInterval(() => {
			void this.sweepShadows();
		}, 60_000);
		this.shadowTimer.unref();
		void this.sweepShadows();
	}

	stopShadowSweeper(): void {
		if (this.shadowTimer) {
			clearInterval(this.shadowTimer);
			this.shadowTimer = null;
		}
	}

	private async liveOrderUnfilled(orderHash: string): Promise<boolean> {
		try {
			const order = await this.predictApi.fetchOrderByHash(orderHash);
			return BigInt(order.amountFilled || "0") === 0n;
		} catch (err) {
			this.logger.log(
				"SETTLE",
				"Could not fetch live order — assuming filled",
				{
					orderHash,
					error: err instanceof Error ? err.message : String(err),
				},
			);
			return false;
		}
	}

	private async findActualFill(
		job: SettlementJob,
	): Promise<ActualFillResult | null> {
		try {
			const wantedMarket = Number(job.marketId);
			const matches: PredictMatch[] = [];
			let cursor: string | undefined;
			for (let page = 0; page < MATCH_PAGES; page++) {
				const res = await this.predictApi.fetchMatches(cursor);
				for (const m of res.data ?? []) {
					if (Number(m.market?.id) === wantedMarket) matches.push(m);
				}
				if (matches.length || !res.cursor) break;
				cursor = res.cursor;
			}
			if (!matches.length) {
				this.logger.log(
					"SETTLE",
					"No matching fill found — using expected fill",
					{
						candle_open_ts: job.candleOpenTs,
						recordId: job.recordId,
					},
				);
				return null;
			}

			const dec = (v: string): number =>
				/^\d{10,}$/.test(v) ? Number(BigInt(v)) / 1e18 : Number(v);
			let weight = 0;
			let weighted = 0;
			for (const m of matches) {
				const p = dec(m.priceExecuted);
				const w = dec(m.amountFilled);
				if (!(p > 0 && p < 1)) {
					this.logger.log(
						"SETTLE",
						"Unexpected priceExecuted — using expected fill",
						{
							candle_open_ts: job.candleOpenTs,
							recordId: job.recordId,
							priceExecuted: m.priceExecuted,
						},
					);
					return null;
				}
				if (!(w > 0)) {
					this.logger.log(
						"SETTLE",
						"Unexpected amountFilled — using expected fill",
						{
							candle_open_ts: job.candleOpenTs,
							recordId: job.recordId,
							amountFilled: m.amountFilled,
						},
					);
					return null;
				}
				weight += w;
				weighted += w * p;
			}

			const price = weighted / weight;
			const grossShares = weight;
			const cost = weighted;
			let feeUsdt = 0;
			let feeShares = 0;
			for (const m of matches) {
				const p = dec(m.priceExecuted);
				const s = dec(m.amountFilled);
				const f = (job.feeRateBps / 10_000) * Math.min(p, 1 - p) * s;
				feeUsdt += f;
				feeShares += f / p;
			}
			const netShares = grossShares - feeShares;

			return {
				cost,
				price,
				netShares,
				feeUsdt,
				txHash: matches[0]?.transactionHash ?? null,
				slippagePct: ((price - job.expectedPrice) / job.expectedPrice) * 100,
				matchJson: JSON.stringify(matches),
			};
		} catch (err) {
			this.logger.log(
				"SETTLE",
				"Could not load real fill — using expected fill",
				{
					candle_open_ts: job.candleOpenTs,
					recordId: job.recordId,
					error: err instanceof Error ? err.message : String(err),
				},
			);
			return null;
		}
	}

	private async resolveAndSettle(
		job: SettlementJob,
		attempt = 1,
	): Promise<void> {
		await this.logger.withLogRef(
			job.candleOpenTs,
			async () => {
				const tag = job.dryRun ? "DRY-RUN" : "LIVE";
				try {
					const existingState = await this.orderRepo.getOrderSettlementState(
						job.recordId,
					);
					if (!existingState || existingState.result_status !== null) {
						if (existingState?.result_status !== "EXITED") return;
						this.logger.log(
							tag,
							"Skipping hold-to-expiry settlement — position exited early",
							{
								candle_open_ts: job.candleOpenTs,
								recordId: job.recordId,
							},
						);
						return;
					}

					const { data: market } =
						await this.predictApi.authedGet<MarketResolution>(
							`/markets/${job.marketId}`,
						);

					if (market.status !== "RESOLVED") {
						if (attempt < RESOLVE_MAX_ATTEMPTS) {
							setTimeout(
								() => this.resolveAndSettle(job, attempt + 1),
								RESOLVE_RETRY_MS,
							);
						} else {
							setTimeout(() => this.resolveAndSettle(job, 1), 300_000);
							this.logger.log(
								tag,
								"Market still unresolved — retrying in five minutes",
								{
									candle_open_ts: job.candleOpenTs,
									recordId: job.recordId,
									marketId: job.marketId,
								},
							);
						}
						return;
					}

					if (!job.dryRun && (await this.liveOrderUnfilled(job.orderHash))) {
						await this.orderRepo.settleOrder(
							job.recordId,
							"UNFILLED",
							"N/A",
							"0",
							"0",
							"0",
							"0",
						);
						this.apiCache?.invalidateTrades(job.dryRun);
						this.logger.log(tag, "Order never filled", {
							candle_open_ts: job.candleOpenTs,
							recordId: job.recordId,
						});
						return;
					}

					let shares = parseFloat(job.sharesBought);
					let feeUsdt = job.feeUsdt;
					let cost = Number(job.amountUsdt);
					if (!job.dryRun) {
						const actual = await this.findActualFill(job);
						if (actual) {
							shares = actual.netShares;
							feeUsdt = actual.feeUsdt;
							cost = actual.cost;
							await this.orderRepo.updateActualFill(job.recordId, {
								actual_price: actual.price,
								actual_shares: actual.netShares,
								actual_fee_usdt: actual.feeUsdt,
								actual_tx_hash: actual.txHash,
								slippage_pct: actual.slippagePct,
								actual_match_json: actual.matchJson,
							});
							this.logger.log(tag, "Real fill recorded", {
								candle_open_ts: job.candleOpenTs,
								recordId: job.recordId,
								expectedPrice: job.expectedPrice.toFixed(4),
								actualPrice: actual.price.toFixed(4),
								slippagePct: actual.slippagePct.toFixed(2),
							});
						}
					}

					const wonOutcome = market.outcomes.find((o) => o.status === "WON");

					let status: "WIN" | "LOSS" | "PUSH";
					if (!wonOutcome) {
						status = "PUSH";
					} else {
						status = didWin(job.direction, wonOutcome.name) ? "WIN" : "LOSS";
					}

					let grossPayout: number;
					let netPnl: number;

					if (status === "WIN") {
						grossPayout = shares;
						netPnl = shares - cost;
					} else if (status === "LOSS") {
						grossPayout = 0;
						netPnl = -cost;
					} else {
						grossPayout = cost;
						netPnl = 0;
					}
					const roi = (netPnl / cost) * 100;

					await this.orderRepo.settleOrder(
						job.recordId,
						status,
						wonOutcome?.name ?? "N/A",
						grossPayout.toFixed(6),
						feeUsdt.toFixed(6),
						netPnl.toFixed(6),
						roi.toFixed(4),
					);
					this.apiCache?.invalidateTrades(job.dryRun);

					this.logger.log(tag, "Trade settled", {
						candle_open_ts: job.candleOpenTs,
						recordId: job.recordId,
						status,
						netPnl: netPnl.toFixed(4),
						roi: `${roi.toFixed(2)}%`,
					});
				} catch (err) {
					this.logger.log(tag, "Failed to settle", {
						candle_open_ts: job.candleOpenTs,
						recordId: job.recordId,
						marketId: job.marketId,
						error: err instanceof Error ? err.message : String(err),
					});
					// A temporary API or database failure must not strand the order.
					setTimeout(() => this.resolveAndSettle(job, 1), 300_000);
				}
			},
			job.dryRun,
		);
	}

	private async sweepShadows(): Promise<void> {
		if (this.sweeping) return;
		this.sweeping = true;
		try {
			const now = Date.now();
			for (const sig of await this.signalRepo.getPendingShadows()) {
				if (new Date(sig.market_ends_at).getTime() + SETTLE_DELAY_MS > now)
					continue;
				const sigDryRun =
					sig.dry_run === 1 ? true : sig.dry_run === 0 ? false : null;
				try {
					const { data: market } =
						await this.predictApi.authedGet<MarketResolution>(
							`/markets/${sig.market_id}`,
						);
					if (market.status !== "RESOLVED") continue;

					const won = market.outcomes.find((o) => o.status === "WON");
					const status = !won
						? "PUSH"
						: didWin(sig.direction as Direction, won.name)
							? "WIN"
							: "LOSS";
					const pnl =
						status === "WIN"
							? sig.net_shares - sig.amount_usdt
							: status === "LOSS"
								? -sig.amount_usdt
								: 0;
					await this.signalRepo.settleShadow(sig.id, status, pnl);
					this.apiCache?.invalidateSignals(sigDryRun);
					this.logger.withLogRef(
						sig.candle_open_ts ?? "unknown",
						() =>
							this.logger.log("SHADOW", "Skipped signal settled", {
								signalId: sig.id,
								status,
								wouldHavePnl: pnl.toFixed(4),
							}),
						sigDryRun,
					);
				} catch (err) {
					this.logger.withLogRef(
						sig.candle_open_ts ?? "unknown",
						() =>
							this.logger.log("SHADOW", "Failed to settle skipped signal", {
								signalId: sig.id,
								error: err instanceof Error ? err.message : String(err),
							}),
						sigDryRun,
					);
				}
			}
		} finally {
			this.sweeping = false;
		}
	}
}
