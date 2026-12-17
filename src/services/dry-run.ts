// services/dry-run.ts
import { ChainId, OrderBuilder, Side } from "@predictdotfun/sdk";
import { formatUnits, parseUnits, Wallet } from "ethers";
import { config } from "../lib/config";
import { log } from "../lib/logger";
import type { Direction } from "../types/predict";
import {
	bookStats,
	checkEdge,
	checkLiquidity,
	type DecisionContext,
	getActiveMarket,
	getDirectionalBook,
	resolveOutcome,
	simulateMarketBuy,
} from "./market";

export interface DryRunResult {
	marketId: number | string;
	endsAt: string;
	entryPricePerShare: string; // avg fill price, wei
	sharesBought: string; // shares held after fee
	feeUsdt: number;
	context: DecisionContext;
}

/** Same steps as placeOrder() up to signing, then simulates the fill. */
export async function dryRunOrder(
	direction: Direction,
	amount: string,
	candleOpenTs?: number,
	confidence = 1,
	snapshotSeconds?: number,
	allowBelowMinEdge = false,
	approvedExpectedReturn?: number,
): Promise<DryRunResult> {
	const ctx = {
		candle_open_ts: candleOpenTs,
		snapshot_seconds: snapshotSeconds,
	};

	const { round, market } = await getActiveMarket(
		candleOpenTs,
		snapshotSeconds,
	);
	resolveOutcome(market, direction);

	const fetchStart = Date.now();
	const book = await getDirectionalBook(market, direction);
	const bookFetchMs = Date.now() - fetchStart;
	checkLiquidity(book, amount, market.title, candleOpenTs, snapshotSeconds);

	// Same SDK calculation as live: if live would reject, dry run rejects.
	const chainId =
		config.network === "mainnet" ? ChainId.BnbMainnet : ChainId.BnbTestnet;
	const builder = await OrderBuilder.make(
		chainId,
		new Wallet(config.privateKey),
	);
	const amounts = builder.getMarketOrderAmounts(
		{
			side: Side.BUY,
			valueWei: parseUnits(amount, 18),
			slippageBps: BigInt(config.slippageBps),
			isMinAmountOut: true,
		},
		book,
	);

	const fill = simulateMarketBuy(book.asks, Number(amount), market.feeRateBps);
	const minShares = Number(formatUnits(amounts.takerAmount, 18));
	if (fill.grossShares < minShares) {
		throw new Error(
			`Fill ${fill.grossShares} below min-out ${minShares} — live order would fail`,
		);
	}

	const { expectedReturn } = checkEdge(fill, Number(amount), confidence, {
		marketId: market.id,
		endsAt: round.endsAt,
		allowBelowMinEdge,
		approvedExpectedReturn,
	});

	log("DRY-RUN", "Simulated fill", {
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
		marketId: market.id,
		endsAt: round.endsAt,
		entryPricePerShare: parseUnits(fill.avgPrice.toFixed(18), 18).toString(),
		sharesBought: fill.netShares.toFixed(6),
		feeUsdt: fill.feeUsdt,
		context: {
			...bookStats(book),
			expectedReturn,
			bookFetchMs,
			feeRateBps: market.feeRateBps,
		},
	};
}
