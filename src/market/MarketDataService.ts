import type { AppConfig } from "../config/AppConfig";
import type {
	Direction,
	Market,
	MarketOutcome,
	MarketRound,
} from "../domain/types";
import type { AppLogger } from "../infrastructure/logging/AppLogger";
import type { PredictApiClient } from "../infrastructure/predict/PredictApiClient";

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

export interface SellFillEstimate {
	avgPrice: number;
	sharesSold: number;
	grossUsdt: number;
	feeUsdt: number;
	netProceedsUsdt: number;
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

export class TradeSkipped extends Error {
	readonly context: SkipContext;
	constructor(message: string, context: SkipContext) {
		super(message);
		this.context = context;
	}
}

export interface DecisionContext {
	bestAsk: number | null;
	bestBid: number | null;
	askLiquidityUsdt: number;
	expectedReturn: number;
	bookFetchMs: number;
	feeRateBps: number;
}

function decimalsOf(n: number): number {
	const s = n.toString();
	if (s.includes("e-")) return Number(s.split("e-")[1]);
	return s.split(".")[1]?.length ?? 0;
}

export class MarketDataService {
	constructor(
		private readonly config: AppConfig,
		private readonly predictApi: PredictApiClient,
		private readonly logger: AppLogger,
	) {}

	async getActiveMarket(
		candleOpenTs?: number,
		snapshotSeconds?: number,
	): Promise<{
		round: MarketRound;
		market: Market;
	}> {
		const { data: rounds } = await this.predictApi.authedGet<MarketRound[]>(
			`/series/${this.config.seriesSlug}/rounds`,
			{ status: "ACTIVE", first: "20" },
		);

		const now = Date.now();
		const activeRound = rounds.find((r) => {
			const start = new Date(r.startsAt).getTime();
			const end = new Date(r.endsAt).getTime();
			if (r.status !== "OPEN" || now >= end || start > now) return false;
			return (
				candleOpenTs === undefined || Math.abs(start - candleOpenTs) < 1000
			);
		});

		if (!activeRound?.markets?.length) {
			throw new Error(
				candleOpenTs !== undefined
					? `No open round for candle ${new Date(candleOpenTs).toISOString()} — signal too late or round mismatch.`
					: `No open round found for series "${this.config.seriesSlug}" on ${this.config.network}.`,
			);
		}

		const firstMarket = activeRound.markets[0];
		if (!firstMarket) throw new Error("No market found in active round");

		const { data: market } = await this.predictApi.authedGet<Market>(
			`/markets/${firstMarket.id}`,
		);
		if (market.tradingStatus !== "OPEN") {
			throw new Error("Market is not accepting orders");
		}

		this.logger.log("MARKET", "Active market", {
			round: activeRound.title,
			marketId: market.id,
			endsAt: activeRound.endsAt,
			snapshot_seconds: snapshotSeconds,
			candle_open_ts: candleOpenTs,
		});

		return { round: activeRound, market };
	}

	async getMarketById(marketId: string | number): Promise<Market> {
		const { data: market } = await this.predictApi.authedGet<Market>(
			`/markets/${marketId}`,
		);
		return market;
	}

	resolveOutcome(market: Market, direction: Direction): MarketOutcome {
		const target =
			direction === "UP"
				? this.config.upOutcomeName
				: this.config.downOutcomeName;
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

	async getDirectionalBook(
		market: Market,
		direction: Direction,
	): Promise<Orderbook> {
		const { data: raw } = await this.predictApi.authedGet<Orderbook>(
			`/markets/${market.id}/orderbook`,
		);
		if (direction === "UP") return raw;

		const precision =
			market.decimalPrecision ??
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

	checkLiquidity(
		book: Orderbook,
		amountUsdt: string,
		marketTitle: string,
		candleOpenTs?: number,
		snapshotSeconds?: number,
	): void {
		const askCount = book.asks.length;
		const availableUsdt = book.asks.reduce((sum, [p, q]) => sum + p * q, 0);

		this.logger.log("MARKET", "Orderbook", {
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

	simulateMarketBuy(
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

	simulateMarketSell(
		bids: Level[],
		sharesToSell: number,
		feeRateBps: number,
	): SellFillEstimate {
		if (bids.length === 0) {
			throw new Error("No bid liquidity available to sell");
		}
		if (!(sharesToSell > 0)) {
			throw new Error("sharesToSell must be positive");
		}

		const rate = feeRateBps / 10_000;
		let remaining = sharesToSell;
		let soldShares = 0;
		let grossUsdt = 0;
		let feeUsdt = 0;

		for (const [p, q] of bids) {
			if (remaining <= 1e-12) break;
			const fill = Math.min(remaining, q);
			const gross = fill * p;
			const fee = rate * Math.min(p, 1 - p) * fill;
			soldShares += fill;
			grossUsdt += gross;
			feeUsdt += fee;
			remaining -= fill;
		}

		if (remaining > 1e-6) {
			throw new Error(
				`Insufficient bid liquidity: ${remaining.toFixed(6)} shares unfilled`,
			);
		}

		return {
			avgPrice: grossUsdt / soldShares,
			sharesSold: soldShares,
			grossUsdt,
			feeUsdt,
			netProceedsUsdt: grossUsdt - feeUsdt,
		};
	}

	bookStats(book: Orderbook): {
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

	checkEdge(
		fill: FillEstimate,
		amountUsdt: number,
		confidence: number,
		meta: { marketId?: string | number; endsAt?: string } = {},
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

		if (fill.avgPrice > this.config.maxEntryPrice) {
			throw new TradeSkipped(
				`Entry price ${fill.avgPrice.toFixed(4)} above MAX_ENTRY_PRICE ${this.config.maxEntryPrice}`,
				context,
			);
		}
		if (expectedReturn < this.config.minEdge) {
			throw new TradeSkipped(
				`Edge ${(expectedReturn * 100).toFixed(2)}% below MIN_EDGE ${(this.config.minEdge * 100).toFixed(2)}% ` +
					`(confidence ${confidence.toFixed(4)}, entry ${fill.avgPrice.toFixed(4)})`,
				context,
			);
		}
		return { expectedReturn };
	}
}
