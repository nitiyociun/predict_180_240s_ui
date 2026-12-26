import type { AppConfig } from "../config/AppConfig";
import { TradingIdentity } from "../domain/TradingIdentity";
import type {
	Direction,
	LivePredictionPayload,
	PythonPredictionPayload,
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
import { evaluateDecisionResearch } from "./DecisionResearch";
import type { ExitPolicyComparison } from "./ExitPolicyComparison";
import type { SettlementService } from "./SettlementService";
import type { SignalGateService } from "./SignalGateService";
import type { WindowGuard } from "./WindowGuard";

export function buildConsensusSignal(
	payload: PythonPredictionPayload,
): LivePredictionPayload | null {
	const predictions = Object.values(payload.predictions_by_model);
	if (predictions.length < 2) return null;
	const direction = predictions[0]?.predict_direction;
	if (
		(direction !== "UP" && direction !== "DOWN") ||
		predictions.some((prediction) => prediction.predict_direction !== direction)
	) {
		return null;
	}
	return {
		event: payload.event,
		timestamp_utc: payload.timestamp_utc,
		candle_open_ts: payload.candle_open_ts,
		snapshot_seconds: payload.snapshot_seconds,
		predict_direction: direction,
		probability_up:
			predictions.reduce(
				(sum, prediction) => sum + prediction.probability_up,
				0,
			) / predictions.length,
		confidence: Math.min(
			...predictions.map((prediction) => prediction.confidence),
		),
		threshold: Math.max(
			...predictions.map((prediction) => prediction.threshold),
		),
		model_type: [
			...new Set(predictions.map((prediction) => prediction.model_type)),
		].join(","),
		price_usdt: payload.price_usdt ?? 0,
		snapshot_price_usdt: payload.price_usdt ?? 0,
		candle_open_price: payload.candle_open_price ?? null,
	};
}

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
		private readonly exitComparison: ExitPolicyComparison,
		private readonly logger: AppLogger,
	) {}

	private async observeDecisionResearch(
		payload: PythonPredictionPayload,
	): Promise<void> {
		const d = payload.decision_research;
		if (!d || !this.config.decisionShadowEnabled) return;
		try {
			const confidence = Math.max(d.probability_up, 1 - d.probability_up);
			const side = d.probability_up >= 0.5 ? "UP" : "DOWN";
			const preliminary = evaluateDecisionResearch(
				d,
				null,
				this.config.decisionMinConfidence,
				this.config.decisionMaxLossUsdt,
			);
			if (preliminary.reason !== "invalid_or_unavailable_quote") {
				this.logger.log("DECISION_SHADOW", "Decision abstained", {
					...d,
					...preliminary,
				});
				return;
			}
			const age = Date.now() - Date.parse(payload.timestamp_utc);
			if (age < -1000 || age > 5000) throw new Error("Stale prediction");
			const amount = this.config.orderAmountMinUsdt;
			if (
				!Number.isFinite(amount) ||
				amount <= 0 ||
				amount > this.config.decisionMaxLossUsdt
			)
				throw new Error("Minimum order exceeds shadow loss budget");
			const { market } = await this.marketData.getActiveMarket(
				payload.candle_open_ts,
				payload.snapshot_seconds,
			);
			const fetchStart = Date.now();
			const book = await this.marketData.getDirectionalBook(market, side);
			const fill = this.marketData.simulateMarketBuy(
				book.asks,
				amount,
				market.feeRateBps,
			);
			const quote = {
				cost: fill.costUsdt,
				netShares: fill.netShares,
				availableCost: book.asks.reduce(
					(sum, [price, quantity]) => sum + price * quantity,
					0,
				),
				ageMs: Date.now() - fetchStart,
			};
			const decision = evaluateDecisionResearch(
				d,
				quote,
				this.config.decisionMinConfidence,
				this.config.decisionMaxLossUsdt,
			);
			this.logger.log(
				"DECISION_SHADOW",
				"Quote evaluated without placing an order",
				{
					...d,
					...decision,
					side,
					confidence,
					quote,
					market_id: market.id,
					candle_open_ts: payload.candle_open_ts,
					snapshot_seconds: payload.snapshot_seconds,
				},
			);
		} catch (error) {
			this.logger.warn("DECISION_SHADOW", "Quote unavailable; no trade", {
				reason: error instanceof Error ? error.message : String(error),
				candle_open_ts: payload.candle_open_ts,
				snapshot_seconds: payload.snapshot_seconds,
			});
		}
	}

	processPythonPrediction(payload: PythonPredictionPayload): Promise<void> {
		return this.processMultiModelPrediction(
			payload,
			"python-cli",
			Date.now(),
		).then(() => undefined);
	}

	private async shadowPriceRejected180s(
		body: LivePredictionPayload,
		signalId: string,
		ip: string,
	): Promise<void> {
		try {
			const { round, market } = await this.marketData.getActiveMarket(
				body.candle_open_ts,
				body.snapshot_seconds,
			);
			const book = await this.marketData.getDirectionalBook(
				market,
				body.predict_direction as Direction,
			);
			this.marketData.checkLiquidity(
				book,
				String(this.config.orderAmountMinUsdt),
				market.title,
				body.candle_open_ts,
				body.snapshot_seconds,
			);
			const fill = this.marketData.simulateMarketBuy(
				book.asks,
				this.config.orderAmountMinUsdt,
				market.feeRateBps,
			);
			await this.signalRepo.updateShadowQuote(signalId, {
				market_id: String(market.id),
				market_ends_at: round.endsAt,
				entry_price: fill.avgPrice,
				net_shares: fill.netShares,
				fee_usdt: fill.feeUsdt,
				expected_return:
					(body.confidence * fill.netShares - fill.costUsdt) / fill.costUsdt,
				amount_usdt: this.config.orderAmountMinUsdt,
			});
		} catch (error) {
			this.logger.warn(
				"POST /order",
				"180s rejected signal shadow quote unavailable",
				{
					ip,
					candle_open_ts: body.candle_open_ts,
					snapshot_seconds: body.snapshot_seconds,
					error: error instanceof Error ? error.message : String(error),
				},
			);
		}
	}

	async processMultiModelPrediction(
		payload: PythonPredictionPayload,
		ip: string,
		receivedAt: number,
	): Promise<ProcessSignalResponse> {
		return this.logger.withContext(
			{
				ref: String(payload.candle_open_ts),
				candleOpenTs: payload.candle_open_ts,
				snapshotSeconds: payload.snapshot_seconds,
			},
			async () => {
				// Research output never enters consensus or the order executor.
				void this.observeDecisionResearch(payload);
				const acceptedEntries = Object.entries(
					payload.predictions_by_model,
				).filter(
					([modelName]) =>
						this.config.livePredictionsModelAllowlist.size === 0 ||
						this.config.livePredictionsModelAllowlist.has(modelName),
				);
				const acceptedPredictions = Object.fromEntries(acceptedEntries);
				for (const [modelName, model] of acceptedEntries) {
					this.logger.log(
						"LIVE_PREDICTION",
						`Model prediction received: ${modelName} ${model.predict_direction}`,
						{
							timestamp_utc: payload.timestamp_utc,
							candle_open_ts: payload.candle_open_ts,
							snapshot_seconds: payload.snapshot_seconds,
							price_usdt: payload.price_usdt,
							candle_open_price: payload.candle_open_price,
							model_name: modelName,
							model_type: model.model_type,
							direction: model.predict_direction,
							probability_up: model.probability_up,
							probability_down: model.probability_down,
							confidence: model.confidence,
							threshold: model.threshold,
						},
					);
				}
				const acceptedPayload: PythonPredictionPayload = {
					event: payload.event,
					timestamp_utc: payload.timestamp_utc,
					candle_open_ts: payload.candle_open_ts,
					snapshot_seconds: payload.snapshot_seconds,
					price_usdt: payload.price_usdt,
					candle_open_price: payload.candle_open_price,
					predictions_by_model: acceptedPredictions,
				};
				const body = buildConsensusSignal(acceptedPayload);
				if (!body) {
					return {
						status: 200,
						body: {
							success: true,
							logged_models: acceptedEntries.map(([name]) => name),
							order_placed: false,
						},
					};
				}
				const result = await this.processSignal(body, ip, receivedAt);
				if (result.status >= 500) {
					this.logger.warn("POST /order", "Consensus prediction failed", {
						status: result.status,
						response: result.body,
						candle_open_ts: payload.candle_open_ts,
					});
				}
				return {
					status: result.status,
					body: {
						...result.body,
						logged_models: acceptedEntries.map(([name]) => name),
						order_placed:
							result.status < 400 && result.body.order_placed !== false,
					},
				};
			},
		);
	}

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
		const mode = TradingIdentity.modeFromDryRun(
			this.config.dryRun || this.config.liveEntriesPaused,
		);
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
			{
				candleOpenTs: Number.isSafeInteger(body?.candle_open_ts)
					? body.candle_open_ts
					: null,
				snapshotSeconds: Number.isInteger(body?.snapshot_seconds)
					? body.snapshot_seconds
					: null,
			},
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
			afterRecorded?: (signalId: string) => void,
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
				.then((signalId) => afterRecorded?.(signalId))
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
			const is180sConfidenceRejection =
				snapshot_seconds === 180 &&
				validationErr.error.startsWith(
					"180s snapshot requires confidence strictly above ",
				);
			recordSignal(
				"REJECTED",
				validationErr.error,
				{},
				is180sConfidenceRejection
					? (signalId) => {
							void this.shadowPriceRejected180s(body, signalId, ip);
						}
					: undefined,
			);
			return {
				status: validationErr.status,
				body: { success: false, error: validationErr.error },
			};
		}

		if (identity.dryRun && !this.exitComparison.ready) {
			const reason = "Exit comparison unavailable; paper entry skipped.";
			recordSignal("REJECTED", reason);
			return {
				status: 200,
				body: { success: true, order_placed: false, skipped: true, reason },
			};
		}

		const executionDisabledReason = this.config.executionDisabledReason;
		if (executionDisabledReason) {
			const reason = `${executionDisabledReason} Prediction logged; order skipped.`;
			this.logger.warn("POST /order", reason, {
				ip,
				tradingKey: identity.key,
				candle_open_ts,
				snapshot_seconds,
			});
			recordSignal("SKIPPED", reason);
			return {
				status: 200,
				body: { success: true, order_placed: false, skipped: true, reason },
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
				let shadowFields: Partial<SignalRecord> = {};
				try {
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
					shadowFields = {
						market_id: String(market.id),
						market_ends_at: round.endsAt,
						entry_price: fill.avgPrice,
						net_shares: fill.netShares,
						fee_usdt: fill.feeUsdt,
						expected_return:
							(confidence * fill.netShares - fill.costUsdt) / fill.costUsdt,
						amount_usdt: this.config.orderAmountMinUsdt,
					};
				} catch (error) {
					this.logger.warn(
						"POST /order",
						"UT Bot conflict quote unavailable; recording skip without quote",
						{
							candle_open_ts,
							error: error instanceof Error ? error.message : String(error),
						},
					);
				}

				this.logger.log("POST /order", `Skipped — ${utConflict}`, {
					ip,
					candle_open_ts,
					confidence,
					direction,
				});
				recordSignal("SKIPPED", utConflict, shadowFields);
				return {
					status: 200,
					body: {
						success: true,
						order_placed: false,
						skipped: true,
						reason: utConflict,
					},
				};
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

			if (identity.dryRun) {
				try {
					await this.exitComparison.register({
						order_id: recordId,
						market_id: String(r.marketId),
						candle_open_ts,
						direction,
						ends_at: r.endsAt,
						cost_usdt: Number(amount),
						net_shares: Number(r.sharesBought),
						candle_open_price: O,
						signal_price_btc: signalPriceBtc,
						exit_k: this.config.exitK,
						initial_signal: utState?.current ?? "NONE",
						started_at_ms: Date.now(),
					});
				} catch (error) {
					this.exitComparison.pauseNewTrials();
					this.logger.error(
						"EXIT_COMPARE",
						"Paper trial registration failed; new paper entries paused",
						{
							recordId,
							error: String(error),
						},
					);
				}
			}
			// New positions settle at expiry. Existing exit monitors are recovered separately.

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
			if (/^(?:no|insufficient) ask liquidity\b/i.test(message)) {
				const reason = `no_liquidity: ${message}`;
				this.logger.warn("POST /order", "Skipped — no liquidity", {
					ip,
					candle_open_ts,
					snapshot_seconds,
					direction: predict_direction,
					reason,
				});
				recordSignal("SKIPPED", reason);
				return {
					status: 200,
					body: {
						success: true,
						order_placed: false,
						skipped: true,
						reason,
					},
				};
			}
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
