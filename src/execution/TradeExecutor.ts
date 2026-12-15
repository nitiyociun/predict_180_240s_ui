import {
	type Book,
	ChainId,
	type EIP712TypedData,
	type OrderAmounts,
	OrderBuilder,
	Side,
} from "@predictdotfun/sdk";
import { formatUnits, parseUnits, Wallet } from "ethers";
import type { AppConfig } from "../config/AppConfig";
import type { ExecutionMode } from "../domain/TradingIdentity";
import type {
	Direction,
	Market,
	MarketOutcome,
	MarketRound,
} from "../domain/types";
import type {
	DecisionContext,
	FillEstimate,
	MarketDataService,
	Orderbook,
	SellFillEstimate,
} from "../market/MarketDataService";

export interface BuyOrderRequest {
	direction: Direction;
	amount: string;
	candleOpenTs?: number;
	confidence?: number;
	snapshotSeconds?: number;
}

export interface OrderExecutionResult {
	dryRun: boolean;
	orderId: string;
	orderHash: string;
	marketId: string | number;
	endsAt: string;
	entryPricePerShare: string; // expected avg fill price, wei
	sharesBought: string; // expected shares after fee
	feeUsdt: number;
	context: DecisionContext;
}

export interface SellOrderRequest {
	recordId: string;
	direction: Direction;
	sharesBought: string;
	marketId: string | number;
	candleOpenTs: number;
}

export interface CloseResult {
	dryRun: boolean;
	orderId: string;
	orderHash: string;
	shareSellPrice: number;
	sharesSold: number;
	grossProceedsUsdt: number;
	sellFeeUsdt: number;
	netProceedsUsdt: number;
}

export interface ITradeExecutor {
	readonly mode: ExecutionMode;
	executeBuy(request: BuyOrderRequest): Promise<OrderExecutionResult>;
	executeSell(request: SellOrderRequest): Promise<CloseResult>;
}

export interface PreparedBuy {
	round: MarketRound;
	market: Market;
	outcome: MarketOutcome;
	book: Orderbook;
	bookFetchMs: number;
	fill: FillEstimate;
	expectedReturn: number;
	builder: OrderBuilder;
	wallet: Wallet;
	amounts: OrderAmounts;
}

export interface PreparedSell {
	market: Market;
	outcome: MarketOutcome;
	book: Orderbook;
	bestBid: number | null;
	builder: OrderBuilder;
	wallet: Wallet;
	sellFill: SellFillEstimate;
	amounts: OrderAmounts;
	typedData: EIP712TypedData;
}

export const MIN_SELL_SHARES_WEI = 10_000_000_000_000_000n; // 0.01 shares (SDK minimum)

export function createOrderBuilder(config: AppConfig): {
	wallet: Wallet;
	builder: OrderBuilder | Promise<OrderBuilder>;
} {
	if (!config.privateKey) {
		throw new Error(
			"WALLET_PRIVATE_KEY is not configured; order execution is disabled.",
		);
	}
	const chainId =
		config.network === "mainnet" ? ChainId.BnbMainnet : ChainId.BnbTestnet;
	const wallet = new Wallet(config.privateKey);
	return {
		wallet,
		builder: OrderBuilder.make(chainId, wallet),
	};
}

export function getCtfContractKey(isNegRisk: boolean, isYieldBearing: boolean) {
	if (isYieldBearing) {
		return isNegRisk
			? ("YIELD_BEARING_NEG_RISK_CONDITIONAL_TOKENS" as const)
			: ("YIELD_BEARING_CONDITIONAL_TOKENS" as const);
	}
	return isNegRisk
		? ("NEG_RISK_CONDITIONAL_TOKENS" as const)
		: ("CONDITIONAL_TOKENS" as const);
}

export function toWeiString(decimalStr: string): string {
	const trimmed = decimalStr.trim();
	if (!/^\d+(\.\d+)?$/.test(trimmed)) {
		throw new Error(`Invalid share quantity: ${decimalStr}`);
	}
	const [whole, frac = ""] = trimmed.split(".");
	const clippedFrac = frac.slice(0, 18);
	return clippedFrac.length > 0 ? `${whole}.${clippedFrac}` : `${whole}`;
}

export abstract class BaseTradeExecutor implements ITradeExecutor {
	abstract readonly mode: ExecutionMode;

	constructor(
		protected readonly config: AppConfig,
		protected readonly marketData: MarketDataService,
	) {}

	abstract executeBuy(request: BuyOrderRequest): Promise<OrderExecutionResult>;
	abstract executeSell(request: SellOrderRequest): Promise<CloseResult>;

	protected async prepareBuy(
		request: BuyOrderRequest,
		beforeBookFetch?: (ctx: {
			builder: OrderBuilder;
			wallet: Wallet;
			round: MarketRound;
			market: Market;
			outcome: MarketOutcome;
		}) => Promise<void>,
	): Promise<PreparedBuy> {
		const {
			direction,
			amount,
			candleOpenTs,
			confidence = 1,
			snapshotSeconds,
		} = request;

		const { wallet, builder: builderOrPromise } = createOrderBuilder(
			this.config,
		);
		const builder = await builderOrPromise;

		const { round, market } = await this.marketData.getActiveMarket(
			candleOpenTs,
			snapshotSeconds,
		);
		const outcome = this.marketData.resolveOutcome(market, direction);

		if (beforeBookFetch) {
			await beforeBookFetch({ builder, wallet, round, market, outcome });
		}

		const fetchStart = Date.now();
		const book = await this.marketData.getDirectionalBook(market, direction);
		const bookFetchMs = Date.now() - fetchStart;

		this.marketData.checkLiquidity(
			book,
			amount,
			market.title,
			candleOpenTs,
			snapshotSeconds,
		);

		const fill = this.marketData.simulateMarketBuy(
			book.asks,
			Number(amount),
			market.feeRateBps,
		);
		const { expectedReturn } = this.marketData.checkEdge(
			fill,
			Number(amount),
			confidence,
			{
				marketId: market.id,
				endsAt: round.endsAt,
			},
		);

		const amounts = builder.getMarketOrderAmounts(
			{
				side: Side.BUY,
				valueWei: parseUnits(amount, 18),
				slippageBps: BigInt(this.config.slippageBps),
				isMinAmountOut: true,
			},
			book as Book,
		);

		return {
			round,
			market,
			outcome,
			book,
			bookFetchMs,
			fill,
			expectedReturn,
			builder,
			wallet,
			amounts,
		};
	}

	protected async prepareSell(
		request: SellOrderRequest,
		resolveSharesWei: (ctx: {
			builder: OrderBuilder;
			wallet: Wallet;
			market: Market;
			outcome: MarketOutcome;
		}) => Promise<bigint>,
	): Promise<PreparedSell> {
		const { direction, marketId } = request;

		const market = await this.marketData.getMarketById(marketId);
		if (market.tradingStatus !== "OPEN") {
			throw new Error(
				`Market ${marketId} is not accepting orders (status=${market.tradingStatus})`,
			);
		}

		const outcome = this.marketData.resolveOutcome(market, direction);
		const book = await this.marketData.getDirectionalBook(market, direction);
		const bestBid = book.bids[0]?.[0] ?? null;

		const { wallet, builder: builderOrPromise } = createOrderBuilder(
			this.config,
		);
		const builder = await builderOrPromise;

		const sharesWei = await resolveSharesWei({
			builder,
			wallet,
			market,
			outcome,
		});

		if (sharesWei < MIN_SELL_SHARES_WEI) {
			throw new Error(
				`Share quantity ${formatUnits(sharesWei, 18)} is below SDK minimum 0.01`,
			);
		}

		const sharesNum = Number(formatUnits(sharesWei, 18));
		const sellFill = this.marketData.simulateMarketSell(
			book.bids,
			sharesNum,
			market.feeRateBps,
		);

		const amounts = builder.getMarketOrderAmounts(
			{
				side: Side.SELL,
				quantityWei: sharesWei,
				slippageBps: BigInt(this.config.slippageBps),
			},
			book as Book,
		);

		if (amounts.makerAmount <= 0n || amounts.takerAmount <= 0n) {
			throw new Error(
				`Invalid computed SELL amounts (maker=${amounts.makerAmount}, taker=${amounts.takerAmount})`,
			);
		}

		const order = builder.buildOrder("MARKET", {
			side: Side.SELL,
			tokenId: outcome.onChainId,
			makerAmount: amounts.makerAmount,
			takerAmount: amounts.takerAmount,
			feeRateBps: market.feeRateBps,
		});

		const typedData = builder.buildTypedData(order, {
			isNegRisk: market.isNegRisk,
			isYieldBearing: market.isYieldBearing,
		});

		return {
			market,
			outcome,
			book,
			bestBid,
			builder,
			wallet,
			sellFill,
			amounts,
			typedData,
		};
	}
}

export class ExecutorRegistry {
	private readonly executors: Record<ExecutionMode, ITradeExecutor>;

	constructor(dryRunExecutor: ITradeExecutor, liveExecutor: ITradeExecutor) {
		this.executors = {
			dry_run: dryRunExecutor,
			live: liveExecutor,
		};
	}

	forMode(mode: ExecutionMode): ITradeExecutor {
		return this.executors[mode];
	}

	forDryRun(dryRun: boolean): ITradeExecutor {
		return this.executors[dryRun ? "dry_run" : "live"];
	}
}
