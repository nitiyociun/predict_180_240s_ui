// services/order.ts
import { ChainId, OrderBuilder, Side } from "@predictdotfun/sdk";
import { parseUnits, Wallet } from "ethers";
import { config } from "../lib/config";
import { log } from "../lib/logger";
import { authedPost, getJwt } from "../lib/predict-api";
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

export interface LiveOrderResult {
	orderId: string;
	orderHash: string;
	marketId: string | number;
	endsAt: string;
	entryPricePerShare: string; // expected avg fill price, wei
	sharesBought: string; // expected shares after fee
	feeUsdt: number;
	context: DecisionContext;
}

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

const wallet = new Wallet(config.privateKey);

export async function placeOrder(
	direction: Direction,
	amount = String(config.orderAmountMinUsdt),
	candleOpenTs?: number,
	confidence = 1,
	snapshotSeconds?: number,
	allowBelowMinEdge = false,
	approvedExpectedReturn?: number,
): Promise<LiveOrderResult> {
	if (config.dryRun) {
		throw new Error(
			"placeOrder called in DRY_RUN mode — use dryRunOrder instead",
		);
	}

	if (!/^\d+(\.\d+)?$/.test(amount) || Number(amount) <= 0) {
		throw new Error("Invalid order amount");
	}

	const ctx = {
		candle_open_ts: candleOpenTs,
		snapshot_seconds: snapshotSeconds,
	};

	log("ORDER", `Placing ${direction} order`, {
		...ctx,
		amount,
		network: config.network,
		wallet: wallet.address,
	});

	const chainId =
		config.network === "mainnet" ? ChainId.BnbMainnet : ChainId.BnbTestnet;
	const builder = await OrderBuilder.make(chainId, wallet);

	await getJwt();

	const { round, market } = await getActiveMarket(
		candleOpenTs,
		snapshotSeconds,
	);
	const outcome = resolveOutcome(market, direction);
	log("ORDER", "Market/outcome", {
		...ctx,
		round: round.title,
		market: market.title,
		outcome: outcome.name,
	});

	if (config.autoApprove) {
		const approval = await builder.setApprovals();
		if (!approval.success) throw new Error("Trading approvals failed");
	}

	// FIX: DOWN must be priced from the No side of the book.
	const fetchStart = Date.now();
	const book = await getDirectionalBook(market, direction);
	const bookFetchMs = Date.now() - fetchStart;
	checkLiquidity(book, amount, market.title, candleOpenTs, snapshotSeconds);

	// Expected fill from the same book — identical math to the dry run.
	const fill = simulateMarketBuy(book.asks, Number(amount), market.feeRateBps);
	const { expectedReturn } = checkEdge(fill, Number(amount), confidence, {
		marketId: market.id,
		endsAt: round.endsAt,
		allowBelowMinEdge,
		approvedExpectedReturn,
	});

	const valueWei = parseUnits(amount, 18);
	const amounts = builder.getMarketOrderAmounts(
		{
			side: Side.BUY,
			valueWei,
			slippageBps: BigInt(config.slippageBps),
			isMinAmountOut: true,
		},
		book,
	);

	log("ORDER", "Amounts computed", {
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

	const result = await authedPost<{ orderId: string; orderHash: string }>(
		"/orders",
		{
			data: {
				order: { ...signedOrder, hash },
				pricePerShare: amounts.pricePerShare.toString(),
				strategy: "MARKET",
				slippageBps: amounts.slippageBps.toString(),
				isMinAmountOut: amounts.isMinAmountOut,
			},
		},
	);

	log("ORDER", "Order submitted", {
		...ctx,
		direction,
		amount,
		orderId: result.orderId,
		orderHash: result.orderHash,
	});

	return {
		orderId: result.orderId,
		orderHash: result.orderHash,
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
