import { Side } from "@predictdotfun/sdk";
import { formatUnits, parseUnits } from "ethers";
import type { AppConfig } from "../config/AppConfig";
import type { ExecutionMode } from "../domain/TradingIdentity";
import type { AppLogger } from "../infrastructure/logging/AppLogger";
import type { PredictApiClient } from "../infrastructure/predict/PredictApiClient";
import type { MarketDataService } from "../market/MarketDataService";
import {
	BaseTradeExecutor,
	type BuyOrderRequest,
	type CloseResult,
	getCtfContractKey,
	type OrderExecutionResult,
	type SellOrderRequest,
} from "./TradeExecutor";

export class LiveExecutor extends BaseTradeExecutor {
	readonly mode: ExecutionMode = "live";

	constructor(
		config: AppConfig,
		private readonly predictApi: PredictApiClient,
		marketData: MarketDataService,
		private readonly logger: AppLogger,
	) {
		super(config, marketData);
		if (config.network === "mainnet" && !config.apiKey) {
			throw new Error("PREDICT_API_KEY required on mainnet");
		}
		if (
			!Number.isInteger(config.slippageBps) ||
			config.slippageBps < 0 ||
			config.slippageBps > 10000
		) {
			throw new Error("Invalid SLIPPAGE_BPS");
		}
	}

	async executeBuy(request: BuyOrderRequest): Promise<OrderExecutionResult> {
		const { direction, amount, candleOpenTs, snapshotSeconds } = request;

		if (!/^\d+(\.\d+)?$/.test(amount) || Number(amount) <= 0) {
			throw new Error("Invalid order amount");
		}

		const ctx = {
			candle_open_ts: candleOpenTs,
			snapshot_seconds: snapshotSeconds,
		};

		this.logger.log("ORDER", `Placing ${direction} order`, {
			...ctx,
			amount,
			network: this.config.network,
			wallet: this.predictApi.wallet.address,
		});

		await this.predictApi.getJwt();

		const {
			round,
			market,
			outcome,
			book,
			bookFetchMs,
			fill,
			expectedReturn,
			builder,
			amounts,
		} = await this.prepareBuy(
			request,
			async ({ builder, round, market, outcome }) => {
				this.logger.log("ORDER", "Market/outcome", {
					...ctx,
					round: round.title,
					market: market.title,
					outcome: outcome.name,
				});

				if (this.config.autoApprove) {
					const approval = await builder.setApprovals();
					if (!approval.success) throw new Error("Trading approvals failed");
				}
			},
		);

		this.logger.log("ORDER", "Amounts computed", {
			...ctx,
			makerAmount: amounts.makerAmount.toString(),
			takerAmount: amounts.takerAmount.toString(),
			pricePerShare: amounts.pricePerShare.toString(),
		});

		const order = builder.buildOrder("MARKET", {
			side: Side.BUY,
			tokenId: outcome.onChainId,
			makerAmount: amounts.makerAmount,
			takerAmount: amounts.takerAmount,
			feeRateBps: market.feeRateBps,
		});

		const typedData = builder.buildTypedData(order, {
			isNegRisk: market.isNegRisk,
			isYieldBearing: market.isYieldBearing,
		});

		const signedOrder = await builder.signTypedDataOrder(typedData);
		const hash = builder.buildTypedDataHash(typedData);

		const result = await this.predictApi.authedPost<{
			orderId: string;
			orderHash: string;
		}>("/orders", {
			data: {
				order: { ...signedOrder, hash },
				pricePerShare: amounts.pricePerShare.toString(),
				strategy: "MARKET",
				slippageBps: amounts.slippageBps.toString(),
				isMinAmountOut: amounts.isMinAmountOut,
			},
		});

		this.logger.log("ORDER", "Order submitted", {
			...ctx,
			direction,
			amount,
			orderId: result.orderId,
			orderHash: result.orderHash,
		});

		return {
			dryRun: false,
			orderId: result.orderId,
			orderHash: result.orderHash,
			marketId: market.id,
			endsAt: round.endsAt,
			entryPricePerShare: parseUnits(fill.avgPrice.toFixed(18), 18).toString(),
			sharesBought: fill.netShares.toFixed(6),
			feeUsdt: fill.feeUsdt,
			context: {
				...this.marketData.bookStats(book),
				expectedReturn,
				bookFetchMs,
				feeRateBps: market.feeRateBps,
			},
		};
	}

	async executeSell(request: SellOrderRequest): Promise<CloseResult> {
		const { recordId, direction, sharesBought, marketId, candleOpenTs } =
			request;
		const ctx = { recordId, candle_open_ts: candleOpenTs, marketId };

		const { bestBid, builder, sellFill, amounts, typedData } =
			await this.prepareSell(
				request,
				async ({ builder, wallet, market, outcome }) => {
					const ctfKey = getCtfContractKey(
						market.isNegRisk,
						market.isYieldBearing,
					);
					const ctf = builder.contracts?.[ctfKey];
					if (!ctf) {
						throw new Error(`ConditionalTokens contract ${ctfKey} unavailable`);
					}

					const onChainBalance = await ctf.contract.balanceOf(
						wallet.address,
						outcome.onChainId,
					);
					if (onChainBalance <= 0n) {
						throw new Error(
							`No on-chain share holdings found for token ${outcome.onChainId}`,
						);
					}

					this.logger.log("EXIT", "Fetched on-chain share holdings", {
						...ctx,
						expectedShares: sharesBought,
						onChainShares: formatUnits(onChainBalance, 18),
						tokenId: outcome.onChainId,
					});

					if (this.config.autoApprove) {
						const sellSteps = builder.getApprovalSteps({
							operation: "TRADE",
							isNegRisk: market.isNegRisk,
							isYieldBearing: market.isYieldBearing,
							side: Side.SELL,
						});
						const approval = await builder.runApprovals(sellSteps);
						if (!approval.success) {
							throw new Error("Sell trading approvals failed");
						}
					}

					return onChainBalance;
				},
			);

		await this.predictApi.getJwt();
		const signedOrder = await builder.signTypedDataOrder(typedData);
		const hash = builder.buildTypedDataHash(typedData);

		const result = await this.predictApi.authedPost<{
			orderId: string;
			orderHash: string;
		}>("/orders", {
			data: {
				order: { ...signedOrder, hash },
				pricePerShare: amounts.pricePerShare.toString(),
				strategy: "MARKET",
				slippageBps: amounts.slippageBps.toString(),
				isMinAmountOut: amounts.isMinAmountOut,
			},
		});

		const sdkAvgPrice = Number(formatUnits(amounts.pricePerShare, 18));
		const shareSellPrice = sdkAvgPrice > 0 ? sdkAvgPrice : sellFill.avgPrice;

		this.logger.log("EXIT", "Live close submitted", {
			...ctx,
			direction,
			sharesSold: sellFill.sharesSold.toFixed(6),
			orderId: result.orderId,
			orderHash: result.orderHash,
			bestBid,
			shareSellPrice: Number(shareSellPrice.toFixed(6)),
			netProceedsUsdt: Number(sellFill.netProceedsUsdt.toFixed(6)),
		});

		return {
			dryRun: false,
			orderId: result.orderId,
			orderHash: result.orderHash,
			shareSellPrice,
			sharesSold: sellFill.sharesSold,
			grossProceedsUsdt: sellFill.grossUsdt,
			sellFeeUsdt: sellFill.feeUsdt,
			netProceedsUsdt: sellFill.netProceedsUsdt,
		};
	}
}
