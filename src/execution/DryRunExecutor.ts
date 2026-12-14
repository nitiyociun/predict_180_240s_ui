import { formatUnits, parseUnits } from "ethers";
import type { AppConfig } from "../config/AppConfig";
import type { ExecutionMode } from "../domain/TradingIdentity";
import type { AppLogger } from "../infrastructure/logging/AppLogger";
import type { MarketDataService } from "../market/MarketDataService";
import {
	BaseTradeExecutor,
	type BuyOrderRequest,
	type CloseResult,
	type OrderExecutionResult,
	type SellOrderRequest,
	toWeiString,
} from "./TradeExecutor";

export class DryRunExecutor extends BaseTradeExecutor {
	readonly mode: ExecutionMode = "dry_run";

	constructor(
		config: AppConfig,
		marketData: MarketDataService,
		private readonly logger: AppLogger,
	) {
		super(config, marketData);
	}

	async executeBuy(request: BuyOrderRequest): Promise<OrderExecutionResult> {
		const { direction, candleOpenTs, snapshotSeconds } = request;
		const ctx = {
			candle_open_ts: candleOpenTs,
			snapshot_seconds: snapshotSeconds,
		};

		const { round, market, book, bookFetchMs, fill, expectedReturn, amounts } =
			await this.prepareBuy(request);

		const minShares = Number(formatUnits(amounts.takerAmount, 18));
		if (fill.grossShares < minShares) {
			throw new Error(
				`Fill ${fill.grossShares} below min-out ${minShares} — live order would fail`,
			);
		}

		this.logger.log("DRY-RUN", "Simulated fill", {
			...ctx,
			direction,
			avgPrice: fill.avgPrice.toFixed(4),
			grossShares: fill.grossShares.toFixed(6),
			feeUsdt: fill.feeUsdt.toFixed(6),
			netShares: fill.netShares.toFixed(6),
			minSharesLive: minShares.toFixed(6),
			expectedReturnPct: (expectedReturn * 100).toFixed(2),
		});

		return {
			dryRun: true,
			orderId: crypto.randomUUID(),
			orderHash: crypto.randomUUID(),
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

		const { bestBid, sellFill, amounts } = await this.prepareSell(
			request,
			async () => parseUnits(toWeiString(sharesBought), 18),
		);

		const simOrderId = crypto.randomUUID();
		const simOrderHash = crypto.randomUUID();
		this.logger.log("EXIT", "Dry-run close built & simulated (not submitted)", {
			...ctx,
			direction,
			sharesSold: sellFill.sharesSold.toFixed(6),
			bestBid,
			shareSellPrice: Number(sellFill.avgPrice.toFixed(6)),
			grossProceedsUsdt: Number(sellFill.grossUsdt.toFixed(6)),
			sellFeeUsdt: Number(sellFill.feeUsdt.toFixed(6)),
			netProceedsUsdt: Number(sellFill.netProceedsUsdt.toFixed(6)),
			makerAmount: amounts.makerAmount.toString(),
			takerAmount: amounts.takerAmount.toString(),
			sdkPricePerShare: formatUnits(amounts.pricePerShare, 18),
		});

		return {
			dryRun: true,
			orderId: simOrderId,
			orderHash: simOrderHash,
			shareSellPrice: sellFill.avgPrice,
			sharesSold: sellFill.sharesSold,
			grossProceedsUsdt: sellFill.grossUsdt,
			sellFeeUsdt: sellFill.feeUsdt,
			netProceedsUsdt: sellFill.netProceedsUsdt,
		};
	}
}
