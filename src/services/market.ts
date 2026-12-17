// services/market.ts — shared by live (order.ts) and dry run (dry-run.ts)
// so both use the exact same market, orderbook and liquidity logic.
import { config } from "../lib/config";
import { log } from "../lib/logger";
import { authedGet } from "../lib/predict-api";
import type {
	Direction,
	Market,
	MarketOutcome,
	MarketRound,
} from "../types/predict";

export type Level = [price: number, shares: number];

export interface Orderbook {
	asks: Level[];
	bids: Level[];
	marketId: number;
	updateTimestampMs: number;
}

export interface FillEstimate {
	avgPrice: number;
	grossShares: number;
	feeShares: number;
	feeUsdt: number;
	netShares: number;
	costUsdt: number;
}

/**
 * candleOpenTs: when given, only the round that started at that candle is
 * accepted, so a late signal never trades the next round.
 */
export async function getActiveMarket(
	candleOpenTs?: number,
	snapshotSeconds?: number,
): Promise<{
	round: MarketRound;
	market: Market;
}> {
	const { data: rounds } = await authedGet<MarketRound[]>(
		`/series/${config.seriesSlug}/rounds`,
		{ status: "ACTIVE", first: "20" },
	);

	const now = Date.now();
	const activeRound = rounds.find((r) => {
		const start = new Date(r.startsAt).getTime();
		const end = new Date(r.endsAt).getTime();
		if (r.status !== "OPEN" || now >= end || start > now) return false;
		return candleOpenTs === undefined || Math.abs(start - candleOpenTs) < 1000;
	});

	if (!activeRound?.markets?.length) {
		throw new Error(
			candleOpenTs !== undefined
				? `No open round for candle ${new Date(candleOpenTs).toISOString()} — signal too late or round mismatch.`
				: `No open round found for series "${config.seriesSlug}" on ${config.network}.`,
		);
	}

	const firstMarket = activeRound.markets[0];
	if (!firstMarket) throw new Error("No market found in active round");

	const { data: market } = await authedGet<Market>(
		`/markets/${firstMarket.id}`,
	);
	if (market.tradingStatus !== "OPEN")
		throw new Error("Market is not accepting orders");

	log("MARKET", "Active market", {
		round: activeRound.title,
		marketId: market.id,
		endsAt: activeRound.endsAt,
		snapshot_seconds: snapshotSeconds,
		candle_open_ts: candleOpenTs,
	});

	return { round: activeRound, market };
}

export function resolveOutcome(
	market: Market,
	direction: Direction,
): MarketOutcome {
	const target =
		direction === "UP" ? config.upOutcomeName : config.downOutcomeName;
	const aliases =
		direction === "UP" ? [target, "UP", "YES"] : [target, "DOWN", "NO"];
	const outcome = market.outcomes.find((o) =>
		aliases.includes(o.name.toUpperCase()),
	);
	if (!outcome) {
		throw new Error(
			`Outcome not found: ${direction}. Available: ${market.outcomes.map((o) => o.name).join(", ")}`,
		);
	}
	return outcome;
}

function decimalsOf(n: number): number {
	const s = n.toString();
	if (s.includes("e-")) return Number(s.split("e-")[1]);
	return s.split(".")[1]?.length ?? 0;
}

/**
 * Orderbook seen from the outcome we are buying.
 * Predict prices the book in Yes (UP). For No (DOWN): asks = 1 − Yes bids,
 * bids = 1 − Yes asks, rounded to the market's decimal precision.
 */
export async function getDirectionalBook(
	market: Market,
	direction: Direction,
): Promise<Orderbook> {
	const { data: raw } = await authedGet<Orderbook>(
		`/markets/${market.id}/orderbook`,
	);
	if (direction === "UP") return raw;

	const precision =
		(market as { decimalPrecision?: number }).decimalPrecision ??
		Math.max(2, ...[...raw.asks, ...raw.bids].map(([p]) => decimalsOf(p)));
	const factor = 10 ** precision;
	const flip = ([p, q]: Level): Level => [
		Math.round(factor - p * factor) / factor,
		q,
	];

	return {
		...raw,
		asks: raw.bids.map(flip).sort((a, b) => a[0] - b[0]),
		bids: raw.asks.map(flip).sort((a, b) => b[0] - a[0]),
	};
}

export function checkLiquidity(
	book: Orderbook,
	amountUsdt: string,
	marketTitle: string,
	candleOpenTs?: number,
	snapshotSeconds?: number,
): void {
	const askCount = book.asks.length;
	const availableUsdt = book.asks.reduce((sum, [p, q]) => sum + p * q, 0);

	log("MARKET", "Orderbook", {
		marketTitle,
		bestAsk: book.asks[0]?.[0],
		asks: askCount,
		availableLiquidityUsdt: availableUsdt.toFixed(4),
		requestedUsdt: amountUsdt,
		candle_open_ts: candleOpenTs,
		snapshot_seconds: snapshotSeconds,
	});

	if (askCount === 0) {
		throw new Error(`No ask liquidity in market "${marketTitle}".`);
	}
	if (Number(amountUsdt) > availableUsdt) {
		throw new Error(
			`Insufficient ask liquidity: requested ${amountUsdt} USDT, ` +
				`only ${availableUsdt.toFixed(4)} USDT available.`,
		);
	}
}

/**
 * Walks the asks like a market buy fills.
 * Taker fee per fill = feeRate × min(p, 1−p) × shares (USDT),
 * taken from the shares received on a buy.
 */
export function simulateMarketBuy(
	asks: Level[],
	amountUsdt: number,
	feeRateBps: number,
): FillEstimate {
	const rate = feeRateBps / 10_000;
	let remaining = amountUsdt;
	let grossShares = 0;
	let feeShares = 0;
	let feeUsdt = 0;

	for (const [p, q] of asks) {
		if (remaining <= 1e-12) break;
		const cost = Math.min(remaining, p * q);
		const shares = cost / p;
		const fee = rate * Math.min(p, 1 - p) * shares;
		grossShares += shares;
		feeUsdt += fee;
		feeShares += fee / p;
		remaining -= cost;
	}

	if (remaining > 1e-9) {
		throw new Error(
			`Insufficient liquidity: ${remaining.toFixed(4)} USDT unfilled`,
		);
	}

	const avgPrice = amountUsdt / grossShares;
	const whole = Math.floor(grossShares * 1e4 + 1e-9) / 1e4;
	const k = whole / grossShares;
	return {
		avgPrice,
		grossShares: whole,
		feeShares: feeShares * k,
		feeUsdt: feeUsdt * k,
		netShares: (grossShares - feeShares) * k,
		costUsdt: whole * avgPrice,
	};
}

export interface SkipContext {
	marketId?: string | number;
	endsAt?: string;
	avgPrice: number;
	netShares: number;
	feeUsdt: number;
	expectedReturn: number;
	amountUsdt: number;
}

/** Thrown when the price/edge rules say not to trade. Not a system failure. */
export class TradeSkipped extends Error {
	context: SkipContext;
	constructor(message: string, context: SkipContext) {
		super(message);
		this.context = context;
	}
}

/** Market state at the moment of the decision, saved with every trade. */
export interface DecisionContext {
	bestAsk: number | null;
	bestBid: number | null;
	askLiquidityUsdt: number;
	expectedReturn: number;
	bookFetchMs: number;
	feeRateBps: number;
}

export function bookStats(book: Orderbook): {
	bestAsk: number | null;
	bestBid: number | null;
	askLiquidityUsdt: number;
} {
	return {
		bestAsk: book.asks[0]?.[0] ?? null,
		bestBid: book.bids[0]?.[0] ?? null,
		askLiquidityUsdt: book.asks.reduce((sum, [p, q]) => sum + p * q, 0),
	};
}

/**
 * Edge gate shared by live and dry run.
 * expected return per USDT = (confidence × net shares − cost) / cost, cost = fill.costUsdt
 * (a winning share pays 1 USDT; confidence is the model's win probability).
 */
export function checkEdge(
	fill: FillEstimate,
	amountUsdt: number,
	confidence: number,
	meta: {
		marketId?: string | number;
		endsAt?: string;
		allowBelowMinEdge?: boolean;
		approvedExpectedReturn?: number;
	} = {},
): { expectedReturn: number } {
	const cost = fill.costUsdt || amountUsdt;
	const expectedReturn = (confidence * fill.netShares - cost) / cost;
	const context: SkipContext = {
		...meta,
		avgPrice: fill.avgPrice,
		netShares: fill.netShares,
		feeUsdt: fill.feeUsdt,
		expectedReturn,
		amountUsdt,
	};

	if (fill.avgPrice > config.maxEntryPrice) {
		throw new TradeSkipped(
			`Entry price ${fill.avgPrice.toFixed(4)} above MAX_ENTRY_PRICE ${config.maxEntryPrice}`,
			context,
		);
	}
	const approvedByGemini =
		meta.allowBelowMinEdge === true &&
		meta.approvedExpectedReturn !== undefined &&
		expectedReturn >= meta.approvedExpectedReturn;
	if (expectedReturn < config.minEdge && !approvedByGemini) {
		throw new TradeSkipped(
			`Edge ${(expectedReturn * 100).toFixed(2)}% below MIN_EDGE ${(config.minEdge * 100).toFixed(2)}% ` +
				`(confidence ${confidence.toFixed(4)}, entry ${fill.avgPrice.toFixed(4)})`,
			context,
		);
	}
	return { expectedReturn };
}
