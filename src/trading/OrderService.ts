import type { AppConfig } from "../config/AppConfig";
import { TradingIdentity } from "../domain/TradingIdentity";
import type {
	Direction,
	LivePredictionPayload,
	SignalOutcome,
	SignalRecord,
} from "../domain/types";
import type { ExecutorRegistry } from "../execution/TradeExecutor";
import type { PositionSizer } from "../features/sizing/PositionSizer";
import type { UtBotService } from "../indicators/ut-bot/UtBotService";
import type {
	IOrderRepository,
	ISignalRepository,
} from "../infrastructure/db/interfaces";
import type { AppLogger } from "../infrastructure/logging/AppLogger";
import {
	type MarketDataService,
	TradeSkipped,
} from "../market/MarketDataService";
import type { ExitMonitorService } from "./ExitMonitorService";
import type { SettlementService } from "./SettlementService";
import type { SignalGateService } from "./SignalGateService";
import type { WindowGuard } from "./WindowGuard";

export interface ProcessSignalResponse {
	status: number;
	body: Record<string, unknown>;
}

export class OrderService {
	constructor(
		private readonly config: AppConfig,
		private readonly windowGuard: WindowGuard,
		private readonly signalGate: SignalGateService,
		private readonly sizer: PositionSizer,
		private readonly marketData: MarketDataService,
		private readonly executors: ExecutorRegistry,
		private readonly utBot: UtBotService,
		private readonly orderRepo: IOrderRepository,
		private readonly signalRepo: ISignalRepository,
		private readonly settlementService: SettlementService,
		private readonly exitMonitorService: ExitMonitorService,
		private readonly logger: AppLogger,
	) {}

	private configSnapshot(feeRateBps?: number): string {
		return JSON.stringify({
			network: this.config.network,
			series: this.config.seriesSlug,
			dryRun: this.config.dryRun,
			orderAmountMinUsdt: this.config.orderAmountMinUsdt,
			orderAmountMaxUsdt: this.config.orderAmountMaxUsdt,
			slippageBps: this.config.slippageBps,
			confidenceThreshold: this.config.confidenceThreshold,
			minEdge: this.config.minEdge,
			maxEntryPrice: this.config.maxEntryPrice,
			minConfidence180s: this.config.minConfidence180s,
			feeRateBps: feeRateBps ?? null,
			exitEnabled: this.config.exitEnabled,
			exitK: this.config.exitK,
		});
	}

	async processSignal(
		body: LivePredictionPayload,
		ip: string,
		receivedAt: number,
	): Promise<ProcessSignalResponse> {
		const mode = TradingIdentity.modeFromDryRun(this.config.dryRun);
		const identity = new TradingIdentity({
			mode,
			symbol: this.config.symbol,
			interval: this.config.interval,
			candleOpenTs: Number(body?.candle_open_ts ?? 0),
		});

		return this.logger.withLogRef(
			body?.candle_open_ts ?? "unknown",
			() => this.executeSignalPipeline(body, identity, ip, receivedAt),
			identity.dryRun,
		);
	}

	private async executeSignalPipeline(
		body: LivePredictionPayload,
		identity: TradingIdentity,
		ip: string,
		receivedAt: number,
	): Promise<ProcessSignalResponse> {
		const { predict_direction, confidence, candle_open_ts, snapshot_seconds } =
			body;

		const recordSignal = (
			outcome: SignalOutcome,
			reason: string | null,
			extra: Partial<SignalRecord> = {},
		): void => {
			this.signalRepo
				.insertSignal({
					candle_open_ts,
					snapshot_seconds,
					direction: predict_direction,
					probability_up: body.probability_up,
					confidence,
					model_type: body.model_type,
					price_usdt: body.price_usdt,
					snapshot_price_usdt: body.snapshot_price_usdt,
					candle_open_price: body.candle_open_price,
					dry_run: identity.dryRun,
					amount_usdt: this.config.orderAmountMinUsdt,
					outcome,
					reason,
					...extra,
				})
				.catch((err) => {
					this.logger.log("POST /order", "Failed to record signal", {
						error: err instanceof Error ? err.message : String(err),
					});
				});
		};

		this.logger.log("POST /order", "Payload received", {
			ip,
			tradingKey: identity.key,
			predict_direction,
			confidence,
			snapshot_seconds,
			candle_open_ts,
			price_usdt: body.price_usdt,
			model_type: body.model_type,
		});

		const validationErr = this.signalGate.validatePayload(body, ip);
		if (validationErr) {
			recordSignal("REJECTED", validationErr.error);
			return {
				status: validationErr.status,
				body: { success: false, error: validationErr.error },
			};
		}

		if (
			await this.orderRepo.hasOrderForCandle(candle_open_ts, identity.dryRun)
		) {
			this.logger.log("POST /order", "Skipped — duplicate candle", {
				ip,
				tradingKey: identity.key,
				candle_open_ts,
			});
			const error = `Order already placed for candle_open_ts ${candle_open_ts}.`;
			recordSignal("REJECTED", error);
			return { status: 409, body: { success: false, error } };
		}

		if (!this.windowGuard.tryAcquire(identity.key)) {
			this.logger.log("POST /order", "Skipped — window already processing", {
				ip,
				tradingKey: identity.key,
				candle_open_ts,
			});
			const error = `Order already placed for candle_open_ts ${candle_open_ts}.`;
			recordSignal("REJECTED", error);
			return { status: 409, body: { success: false, error } };
		}

		let orderPersisted = false;
		try {
			const direction = predict_direction as Direction;
			const utConflict = this.signalGate.checkUtBotConflict(
				body,
				direction,
				ip,
			);

			if (utConflict !== null) {
				const { round, market } = await this.marketData.getActiveMarket(
					candle_open_ts,
					snapshot_seconds,
				);
				const book = await this.marketData.getDirectionalBook(
					market,
					direction,
				);
				this.marketData.checkLiquidity(
					book,
					String(this.config.orderAmountMinUsdt),
					market.title,
					candle_open_ts,
					snapshot_seconds,
				);
				const fill = this.marketData.simulateMarketBuy(
					book.asks,
					this.config.orderAmountMinUsdt,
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
					amountUsdt: this.config.orderAmountMinUsdt,
				});
			}

			const amount = await this.sizer.chooseOrderAmount(
				identity.mode,
				confidence,
				candle_open_ts,
			);

			const executor = this.executors.forMode(identity.mode);
			const r = await executor.executeBuy({
				direction,
				amount,
				candleOpenTs: candle_open_ts,
				confidence,
				snapshotSeconds: snapshot_seconds,
			});

			const utState = this.utBot.getState();
			const maxAgeMs = this.config.utBotMaxAgeMin * 60_000;
			const signalPriceBtc: number | null =
				utState?.latest && Date.now() - utState.latest.at <= maxAgeMs
					? utState.latest.price
					: null;
			const O =
				typeof body.candle_open_price === "number" &&
				Number.isFinite(body.candle_open_price)
					? body.candle_open_price
					: null;

			const recordId = await this.orderRepo.insertOrder({
				event: body.event,
				candle_open_ts,
				snapshot_seconds,
				direction,
				probability_up: body.probability_up,
				confidence,
				threshold: this.config.confidenceThreshold,
				order_amount_usdt: amount,
				order_id: r.orderId,
				order_hash: r.orderHash,
				execution_data: { orderId: r.orderId, orderHash: r.orderHash },
				dry_run: identity.dryRun,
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
				config_json: this.configSnapshot(r.context.feeRateBps),
			});
			orderPersisted = true;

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

			this.settlementService.schedule({
				recordId,
				candleOpenTs: candle_open_ts,
				dryRun: identity.dryRun,
				orderHash: r.orderHash,
				marketId: r.marketId,
				direction,
				sharesBought: r.sharesBought,
				feeUsdt: r.feeUsdt,
				feeRateBps: r.context.feeRateBps,
				expectedPrice: Number(r.entryPricePerShare) / 1e18,
				amountUsdt: amount,
				endsAt: r.endsAt,
			});

			this.exitMonitorService.schedule({
				recordId,
				dryRun: identity.dryRun,
				direction,
				sharesBought: r.sharesBought,
				amountUsdt: amount,
				buyFeeUsdt: r.feeUsdt,
				marketId: r.marketId,
				candleOpenTs: candle_open_ts,
				candleOpenPrice: O,
				signalPriceBtc,
				marketEndsAt: r.endsAt,
			});

			this.logger.log("POST /order", "Order saved", {
				ip,
				tradingKey: identity.key,
				recordId,
				orderId: r.orderId,
				direction,
				snapshot_seconds,
				candle_open_ts,
				amount,
				dryRun: identity.dryRun,
			});

			return {
				status: 200,
				body: {
					success: true,
					data: { orderId: r.orderId, orderHash: r.orderHash },
					dryRun: identity.dryRun,
				},
			};
		} catch (err) {
			if (err instanceof TradeSkipped) {
				this.logger.log("POST /order", `Skipped — ${err.message}`, {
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
				return { status: 422, body: { success: false, error: err.message } };
			}
			const message =
				err instanceof Error ? err.message : "Order placement failed";
			this.logger.log("POST /order", "Order failed", {
				ip,
				candle_open_ts,
				snapshot_seconds,
				direction: predict_direction,
				confidence,
				error: message,
			});
			recordSignal("FAILED", message);
			return { status: 500, body: { success: false, error: message } };
		} finally {
			if (!orderPersisted) {
				this.windowGuard.release(identity.key);
			}
		}
	}
}
