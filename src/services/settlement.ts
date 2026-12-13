// services/settlement.ts — settles paper and live trades from market resolution,
// records real fills for live trades, and shadow-settles skipped signals.
import {
	getPendingSettlements,
	getPendingShadows,
	settleOrder,
	settleShadow,
	updateActualFill,
} from "../lib/db";
import { log, withLogRef } from "../lib/logger";
import { authedGet, fetchMatches, fetchOrderByHash } from "../lib/predict-api";
import type { Direction, PredictMatch } from "../types/predict";

interface MarketResolution {
	tradingStatus: string;
	status: string;
	outcomes: Array<{ name: string; status: string | null; indexSet: number }>;
}

export interface SettlementJob {
	recordId: string;
	candleOpenTs: number;
	dryRun: boolean;
	orderHash: string;
	marketId: string | number;
	direction: Direction;
	sharesBought: string; // expected, net of fee
	feeUsdt: number; // expected
	feeRateBps: number;
	expectedPrice: number; // expected average fill price (0..1)
	amountUsdt: string;
	endsAt: string;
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

/** Live only: a market order that never filled must not count as a trade. */
async function liveOrderUnfilled(orderHash: string): Promise<boolean> {
	try {
		const order = await fetchOrderByHash(orderHash);
		return BigInt(order.amountFilled || "0") === 0n;
	} catch (err) {
		log("SETTLE", "Could not fetch live order — assuming filled", {
			orderHash,
			error: err instanceof Error ? err.message : String(err),
		});
		return false;
	}
}

interface ActualFill {
	cost: number;
	price: number;
	netShares: number;
	feeUsdt: number;
	txHash: string | null;
	slippagePct: number;
	matchJson: string;
}

/**
 * Real execution for a live order, from the wallet's match history.
 * Price is the amount-weighted average of the matches' executed prices.
 * Assumes the order filled for its full USDT amount (market buy of a small size).
 */
async function findActualFill(job: SettlementJob): Promise<ActualFill | null> {
	try {
		const wantedMarket = Number(job.marketId);
		const matches: PredictMatch[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < MATCH_PAGES; page++) {
			const res = await fetchMatches(cursor);
			for (const m of res.data ?? []) {
				if (Number(m.market?.id) === wantedMarket) matches.push(m);
			}
			if (matches.length || !res.cursor) break;
			cursor = res.cursor;
		}
		if (!matches.length) {
			log("SETTLE", "No matching fill found — using expected fill", {
				candle_open_ts: job.candleOpenTs,
				recordId: job.recordId,
			});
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
				log("SETTLE", "Unexpected priceExecuted — using expected fill", {
					candle_open_ts: job.candleOpenTs,
					recordId: job.recordId,
					priceExecuted: m.priceExecuted,
				});
				return null;
			}
			if (!(w > 0)) {
				log("SETTLE", "Unexpected amountFilled — using expected fill", {
					candle_open_ts: job.candleOpenTs,
					recordId: job.recordId,
					amountFilled: m.amountFilled,
				});
				return null;
			}
			weight += w;
			weighted += w * p;
		}
		// Real spend = Σ shares × price (matches the platform to 1e-6 on live fills).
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
		log("SETTLE", "Could not load real fill — using expected fill", {
			candle_open_ts: job.candleOpenTs,
			recordId: job.recordId,
			error: err instanceof Error ? err.message : String(err),
		});
		return null;
	}
}

async function resolveAndSettle(
	job: SettlementJob,
	attempt = 1,
): Promise<void> {
	await withLogRef(job.candleOpenTs, async () => {
		const tag = job.dryRun ? "DRY-RUN" : "LIVE";
		try {
			const { data: market } = await authedGet<MarketResolution>(
				`/markets/${job.marketId}`,
			);

			if (market.status !== "RESOLVED") {
				if (attempt < RESOLVE_MAX_ATTEMPTS) {
					setTimeout(
						() => resolveAndSettle(job, attempt + 1),
						RESOLVE_RETRY_MS,
					);
				} else {
					log(tag, "Unresolved after all retries — left as PENDING", {
						candle_open_ts: job.candleOpenTs,
						recordId: job.recordId,
						marketId: job.marketId,
					});
				}
				return;
			}

			if (!job.dryRun && (await liveOrderUnfilled(job.orderHash))) {
				await settleOrder(job.recordId, "UNFILLED", "N/A", "0", "0", "0", "0");
				log(tag, "Order never filled", {
					candle_open_ts: job.candleOpenTs,
					recordId: job.recordId,
				});
				return;
			}

			let shares = parseFloat(job.sharesBought);
			let feeUsdt = job.feeUsdt;
			let cost = Number(job.amountUsdt);
			if (!job.dryRun) {
				const actual = await findActualFill(job);
				if (actual) {
					shares = actual.netShares;
					feeUsdt = actual.feeUsdt;
					cost = actual.cost;
					await updateActualFill(job.recordId, {
						actual_price: actual.price,
						actual_shares: actual.netShares,
						actual_fee_usdt: actual.feeUsdt,
						actual_tx_hash: actual.txHash,
						slippage_pct: actual.slippagePct,
						actual_match_json: actual.matchJson,
					});
					log(tag, "Real fill recorded", {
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

			await settleOrder(
				job.recordId,
				status,
				wonOutcome?.name ?? "N/A",
				grossPayout.toFixed(6),
				feeUsdt.toFixed(6),
				netPnl.toFixed(6),
				roi.toFixed(4),
			);

			log(tag, "Trade settled", {
				candle_open_ts: job.candleOpenTs,
				recordId: job.recordId,
				status,
				netPnl: netPnl.toFixed(4),
				roi: `${roi.toFixed(2)}%`,
			});
		} catch (err) {
			log(tag, "Failed to settle", {
				candle_open_ts: job.candleOpenTs,
				recordId: job.recordId,
				marketId: job.marketId,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	});
}

export function scheduleSettlement(job: SettlementJob): void {
	const msUntilClose = Math.max(0, new Date(job.endsAt).getTime() - Date.now());
	setTimeout(() => resolveAndSettle(job), msUntilClose + SETTLE_DELAY_MS);
}

/** Call once on startup: re-schedules trades left unsettled by a restart. */
export async function resumePendingSettlements(): Promise<void> {
	const rows = await getPendingSettlements();
	for (const r of rows) {
		let feeRateBps = 0;
		try {
			feeRateBps = Number(JSON.parse(r.config_json ?? "{}").feeRateBps ?? 0);
		} catch {
			// older rows have no config snapshot
		}
		scheduleSettlement({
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
	if (rows.length)
		log("SETTLE", `Resumed ${rows.length} pending settlement(s)`);
}

// ---------------------------------------------------------------------------
// Shadow settlement: signals the rules skipped are settled as if they had
// traded, so you can see whether MIN_EDGE / MAX_ENTRY_PRICE skip winners.
// A periodic sweep keeps this restart-proof without per-signal timers.
// ---------------------------------------------------------------------------
let sweeping = false;

async function sweepShadows(): Promise<void> {
	if (sweeping) return;
	sweeping = true;
	try {
		const now = Date.now();
		for (const sig of await getPendingShadows()) {
			if (new Date(sig.market_ends_at).getTime() + SETTLE_DELAY_MS > now)
				continue;
			try {
				const { data: market } = await authedGet<MarketResolution>(
					`/markets/${sig.market_id}`,
				);
				if (market.status !== "RESOLVED") continue; // try again next sweep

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
				await settleShadow(sig.id, status, pnl);
				withLogRef(sig.candle_open_ts ?? "unknown", () =>
					log("SHADOW", "Skipped signal settled", {
						signalId: sig.id,
						status,
						wouldHavePnl: pnl.toFixed(4),
					}),
				);
			} catch (err) {
				log("SHADOW", "Failed to settle skipped signal", {
					signalId: sig.id,
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	} finally {
		sweeping = false;
	}
}

export function startShadowSweeper(): void {
	setInterval(sweepShadows, 60_000).unref();
	void sweepShadows();
}
