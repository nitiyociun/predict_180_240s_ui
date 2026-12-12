export type Direction = "UP" | "DOWN";

export interface PredictApiResponse<T> {
	success: boolean;
	data: T;
	cursor?: string;
	error?: string;
	message?: string;
}

export interface PredictOrder {
	order: {
		hash: string;
		maker: string;
		signer: string;
		tokenId: string;
		makerAmount: string;
		takerAmount: string;
		side: number;
	};
	id: string;
	marketId: number;
	currency: string;
	amount: string;
	amountFilled: string;
	strategy: string;
	status: string;
}

export interface PredictMatch {
	market: {
		id: number;
		title: string;
		seriesSlug: string;
	};
	taker: {
		amount: string;
		price: string;
		outcome: { name: string };
		signer: string;
		hash: string;
	};
	amountFilled: string;
	priceExecuted: string;
	transactionHash: string;
	executedAt: string;
}

export interface MarketOutcome {
	name: string;
	onChainId: string;
}

export interface Market {
	id: string | number;
	title: string;
	tradingStatus: string;
	outcomes: MarketOutcome[];
	feeRateBps: number;
	isNegRisk: boolean;
	isYieldBearing: boolean;
}

export interface MarketRound {
	title: string;
	startsAt: string;
	endsAt: string;
	status: string;
	markets: Array<{ id: string | number }>;
}
