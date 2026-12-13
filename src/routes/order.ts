import { utBot } from "../indicators/ut_bot_alert/index.ts";
import { extractBearer } from "../lib/auth";
import { config } from "../lib/config";
import { hasOrderForCandle, insertOrder, insertSignal } from "../lib/db";
import { log, withLogRef } from "../lib/logger";
import { dryRunOrder } from "../services/dry-run";
import {
	checkLiquidity,
	getActiveMarket,
	getDirectionalBook,
	simulateMarketBuy,
	TradeSkipped,
} from "../services/market";
import { placeOrder } from "../services/order";
import { scheduleSettlement } from "../services/settlement";
import { chooseOrderAmount } from "../sizing/index";
import type {
	LivePredictionPayload,
	SignalOutcome,
	SignalRecord,
	SnapshotSeconds,
} from "../types/order";
import { VALID_SNAPSHOTS } from "../types/order";

function reject(status: number, error: string): Response {
	return Response.json({ success: false, error }, { status });
}

function configSnapshot(feeRateBps?: number): string {
	return JSON.stringify({
		network: config.network,
		series: config.seriesSlug,
		dryRun: config.dryRun,
		orderAmountMinUsdt: config.orderAmountMinUsdt,
		orderAmountMaxUsdt: config.orderAmountMaxUsdt,
		slippageBps: config.slippageBps,
		confidenceThreshold: config.confidenceThreshold,
		minEdge: config.minEdge,
		maxEntryPrice: config.maxEntryPrice,
		minConfidence180s: config.minConfidence180s,
		feeRateBps: feeRateBps ?? null,
	});
}

export async function handleOrder(req: Request, ip: string): Promise<Response> {
	const receivedAt = Date.now();

	if (extractBearer(req) !== config.apiToken) {
		log("POST /order", "Rejected — invalid or missing token", { ip });
		return reject(401, "Unauthorized");
	}

	let body: LivePredictionPayload;
	try {
		body = (await req.json()) as LivePredictionPayload;
	} catch {
		log("POST /order", "Rejected — invalid JSON body", { ip });
		return reject(400, "Invalid JSON body");
	}

	return withLogRef(body?.candle_open_ts ?? "unknown", () =>
		processSignal(body, ip, receivedAt),
	);
}

async function processSignal(
	body: LivePredictionPayload,
	ip: string,
	receivedAt: number,
): Promise<Response> {
	const { predict_direction, confidence, candle_open_ts, snapshot_seconds } =
		body;

	const recordSignal = (
		outcome: SignalOutcome,
		reason: string | null,
		extra: Partial<SignalRecord> = {},
	): void => {
		insertSignal({
			candle_open_ts,
			snapshot_seconds,
			direction: predict_direction,
			probability_up: body.probability_up,
			confidence,
			model_type: body.model_type,
			price_usdt: body.price_usdt,
			snapshot_price_usdt: body.snapshot_price_usdt,
			candle_open_price: body.candle_open_price,
			dry_run: config.dryRun,
			amount_usdt: config.orderAmountMinUsdt,
			outcome,
			reason,
			...extra,
		}).catch((err) => {
			log("POST /order", "Failed to record signal", {
				error: err instanceof Error ? err.message : String(err),
			});
		});
	};

	log("POST /order", "Payload received", {
		ip,
		predict_direction,
		confidence,
		snapshot_seconds,
		candle_open_ts,
		price_usdt: body.price_usdt,
		model_type: body.model_type,
	});

	if (!VALID_SNAPSHOTS.includes(snapshot_seconds as SnapshotSeconds)) {
		const error = `Invalid snapshot_seconds: ${snapshot_seconds}. Accepted: 180, 240.`;
		recordSignal("REJECTED", error);
		return reject(422, error);
	}

	if (predict_direction !== "UP" && predict_direction !== "DOWN") {
		const error = "Invalid predict_direction. Expected UP or DOWN.";
		recordSignal("REJECTED", error);
		return reject(422, error);
	}

	if (snapshot_seconds === 180 && confidence <= config.minConfidence180s) {
		log("POST /order", "Rejected — 180s confidence too low", {
			ip,
			confidence,
			required: config.minConfidence180s,
			snapshot_seconds,
			candle_open_ts,
		});
		const error = `180s snapshot requires confidence strictly above ${config.minConfidence180s}.`;
		recordSignal("REJECTED", error);
		return reject(422, error);
	}

	const floor = config.confidenceThreshold;
	if (confidence < floor) {
		log("POST /order", "Rejected — below confidence floor", {
			ip,
			confidence,
			floor,
		});
		const error = `Confidence ${confidence} is below floor ${floor}.`;
		recordSignal("REJECTED", error);
		return reject(422, error);
	}

	if (await hasOrderForCandle(candle_open_ts)) {
		log("POST /order", "Skipped — duplicate candle", { ip, candle_open_ts });
		const error = `Order already placed for candle_open_ts ${candle_open_ts}.`;
		recordSignal("REJECTED", error);
		return reject(409, error);
	}

	const utDirection = predict_direction as "UP" | "DOWN";
	const utCheck = utBot.check(utDirection);

	const utConflict: string | null = (() => {
		if (utCheck.aligned) return null;
		const activeConflict =
			utCheck.signal !== "NONE" &&
			((utCheck.signal === "SELL" && predict_direction === "UP") ||
				(utCheck.signal === "BUY" && predict_direction === "DOWN"));
		if (!activeConflict) {
			log("POST /order", "UT Bot silent — proceeding on model confidence", {
				ip,
				snapshot_seconds,
				candle_open_ts,
				confidence,
				direction: predict_direction,
				utReason: utCheck.reason,
				utSignal: utCheck.signal,
			});
			return null;
		}

		// Distance filter: ignore the conflict when the signal fired within
		// 0.12% of the 5m candle open — close enough to be noise.
		const CONFLICT_DISTANCE_THRESHOLD = config.utBotConflictDistanceThreshold;
		const signalPrice = utCheck.signalPrice;
		const candleOpenPrice = body.candle_open_price;
		if (
			signalPrice !== null &&
			candleOpenPrice !== null &&
			candleOpenPrice > 0
		) {
			const distance =
				Math.abs(signalPrice - candleOpenPrice) / candleOpenPrice;
			if (distance <= CONFLICT_DISTANCE_THRESHOLD) {
				log(
					"POST /order",
					"UT Bot conflict within distance threshold — proceeding",
					{
						ip,
						snapshot_seconds,
						candle_open_ts,
						direction: predict_direction,
						utSignal: utCheck.signal,
						signalPrice,
						candleOpenPrice,
						distancePct: (distance * 100).toFixed(4),
						thresholdPct: (CONFLICT_DISTANCE_THRESHOLD * 100).toFixed(2),
					},
				);
				return null;
			}
		}

		log("POST /order", "Skipped — UT Bot active conflict", {
			ip,
			snapshot_seconds,
			candle_open_ts,
			confidence,
			direction: predict_direction,
			reason: utCheck.reason,
			utSignal: utCheck.signal,
			utCurrent: utCheck.state?.current ?? "N/A",
			utLastPrice: utCheck.state?.lastPrice ?? null,
			utConnected: utCheck.state?.connected ?? false,
			utReady: utCheck.state?.ready ?? false,
		});
		return utCheck.reason;
	})();

	try {
		if (utConflict !== null) {
			const { round, market } = await getActiveMarket(
				candle_open_ts,
				snapshot_seconds,
			);
			const book = await getDirectionalBook(market, utDirection);
			checkLiquidity(
				book,
				String(config.orderAmountMinUsdt),
				market.title,
				candle_open_ts,
				snapshot_seconds,
			);
			const fill = simulateMarketBuy(
				book.asks,
				config.orderAmountMinUsdt,
				market.feeRateBps,
			);
			throw new TradeSkipped(utConflict, {
				marketId: market.id,
				endsAt: round.endsAt,
				avgPrice: fill.avgPrice,
				netShares: fill.netShares,
				feeUsdt: fill.feeUsdt,
				expectedReturn:
					(confidence * fill.netShares - fill.costUsdt) / fill.costUsdt,
				amountUsdt: config.orderAmountMinUsdt,
			});
		}

		const amount = await chooseOrderAmount(confidence, candle_open_ts);

		const dryRun = config.dryRun;
		const r = dryRun
			? {
					...(await dryRunOrder(
						predict_direction,
						amount,
						candle_open_ts,
						confidence,
						snapshot_seconds,
					)),
					orderId: crypto.randomUUID(),
					orderHash: crypto.randomUUID(),
				}
			: await placeOrder(
					predict_direction,
					amount,
					candle_open_ts,
					confidence,
					snapshot_seconds,
				);
		const { orderId, orderHash } = r;

		const recordId = await insertOrder({
			event: body.event,
			candle_open_ts,
			snapshot_seconds,
			direction: predict_direction,
			probability_up: body.probability_up,
			confidence,
			threshold: floor,
			order_amount_usdt: amount,
			order_id: orderId,
			order_hash: orderHash,
			execution_data: { orderId, orderHash },
			dry_run: dryRun,
			entry_price_per_share: r.entryPricePerShare,
			shares_bought: r.sharesBought,
			market_ends_at: r.endsAt,
			market_id: String(r.marketId),
			fee_usdt: r.feeUsdt.toFixed(6),
			model_type: body.model_type ?? null,
			price_usdt: body.price_usdt ?? null,
			snapshot_price_usdt: body.snapshot_price_usdt ?? null,
			candle_open_price: body.candle_open_price ?? null,
			best_ask: r.context.bestAsk,
			best_bid: r.context.bestBid,
			ask_liquidity_usdt: r.context.askLiquidityUsdt,
			expected_return: r.context.expectedReturn,
			signal_age_ms: receivedAt - candle_open_ts,
			book_fetch_ms: r.context.bookFetchMs,
			process_ms: Date.now() - receivedAt,
			config_json: configSnapshot(r.context.feeRateBps),
		});

		recordSignal("TRADED", null, {
			order_row_id: recordId,
			market_id: String(r.marketId),
			market_ends_at: r.endsAt,
			entry_price: Number(r.entryPricePerShare) / 1e18,
			net_shares: Number(r.sharesBought),
			fee_usdt: r.feeUsdt,
			expected_return: r.context.expectedReturn,
			amount_usdt: Number(amount),
		});

		scheduleSettlement({
			recordId,
			candleOpenTs: candle_open_ts,
			dryRun,
			orderHash,
			marketId: r.marketId,
			direction: predict_direction,
			sharesBought: r.sharesBought,
			feeUsdt: r.feeUsdt,
			feeRateBps: r.context.feeRateBps,
			expectedPrice: Number(r.entryPricePerShare) / 1e18,
			amountUsdt: amount,
			endsAt: r.endsAt,
		});

		log("POST /order", "Order saved", {
			ip,
			recordId,
			orderId,
			direction: predict_direction,
			snapshot_seconds,
			candle_open_ts,
			amount,
			dryRun: config.dryRun,
		});

		return Response.json({
			success: true,
			data: { orderId, orderHash },
			dryRun: config.dryRun,
		});
	} catch (err) {
		if (err instanceof TradeSkipped) {
			log("POST /order", `Skipped — ${err.message}`, {
				ip,
				candle_open_ts,
				confidence,
				direction: predict_direction,
			});
			recordSignal("SKIPPED", err.message, {
				market_id:
					err.context.marketId === undefined
						? null
						: String(err.context.marketId),
				market_ends_at: err.context.endsAt ?? null,
				entry_price: err.context.avgPrice,
				net_shares: err.context.netShares,
				fee_usdt: err.context.feeUsdt,
				expected_return: err.context.expectedReturn,
				amount_usdt: err.context.amountUsdt,
			});
			return reject(422, err.message);
		}
		const message =
			err instanceof Error ? err.message : "Order placement failed";
		log("POST /order", "Order failed", {
			ip,
			candle_open_ts,
			snapshot_seconds,
			direction: predict_direction,
			confidence,
			error: message,
		});
		recordSignal("FAILED", message);
		return reject(500, message);
	}
}
