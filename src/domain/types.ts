export type Direction = "UP" | "DOWN";

export type SnapshotSeconds = 180 | 240;

export const VALID_SNAPSHOTS: SnapshotSeconds[] = [180, 240];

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
	decimalPrecision?: number;
}

export interface MarketRound {
	title: string;
	startsAt: string;
	endsAt: string;
	status: string;
	markets: Array<{ id: string | number }>;
}

export interface MarketResolution {
	tradingStatus: string;
	status: string;
	outcomes: Array<{ name: string; status: string | null; indexSet: number }>;
}

export interface LivePredictionPayload {
	event: string;
	timestamp_utc: string;
	candle_open_ts: number;
	snapshot_seconds: number;
	predict_direction: string;
	probability_up: number;
	confidence: number;
	threshold: number;
	model_type: string;
	price_usdt: number;
	snapshot_price_usdt: number;
	candle_open_price: number | null;
}

export interface PythonModelPrediction {
	model_name: string;
	model_type: string;
	predict_direction: string;
	probability_up: number;
	probability_down: number;
	confidence: number;
	threshold: number;
	edge_up?: number | null;
	edge_down?: number | null;
}

export interface PythonPredictionPayload {
	event: "live_prediction.created";
	timestamp_utc: string;
	candle_open_ts: number;
	snapshot_seconds: number;
	price_usdt?: number | null;
	candle_open_price?: number | null;
	ask_up?: number | null;
	ask_down?: number | null;
	predictions_by_model: Record<string, PythonModelPrediction>;
}

export interface OrderRecord {
	event: string;
	candle_open_ts: number;
	snapshot_seconds: number;
	direction: string;
	probability_up: number;
	confidence: number;
	threshold: number;
	order_amount_usdt: string;
	order_id: string;
	order_hash: string;
	execution_data: unknown;
	dry_run: boolean;
	entry_price_per_share?: string;
	shares_bought?: string;
	market_ends_at?: string;
	market_id?: string;
	fee_usdt?: string;
	model_type?: string | null;
	price_usdt?: number | null;
	snapshot_price_usdt?: number | null;
	candle_open_price?: number | null;
	best_ask?: number | null;
	best_bid?: number | null;
	ask_liquidity_usdt?: number | null;
	expected_return?: number | null;
	signal_age_ms?: number | null;
	book_fetch_ms?: number | null;
	process_ms?: number | null;
	config_json?: string | null;
}

export interface DbOrder {
	id: string;
	event: string;
	candle_open_ts: number;
	snapshot_seconds: number;
	direction: string;
	probability_up: number;
	confidence: number;
	threshold: number;
	order_amount_usdt: string;
	order_id: string;
	order_hash: string;
	execution_data: string;
	dry_run: number;
	entry_price_per_share: string | null;
	shares_bought: string | null;
	market_ends_at: string | null;
	market_id: string | null;
	result_status: string | null;
	resolved_outcome: string | null;
	gross_payout_usdt: string | null;
	fee_usdt: string | null;
	net_pnl_usdt: string | null;
	roi_pct: string | null;
	created_at: string;
	resolved_at: string | null;
	model_type: string | null;
	price_usdt: number | null;
	snapshot_price_usdt: number | null;
	candle_open_price: number | null;
	best_ask: number | null;
	best_bid: number | null;
	ask_liquidity_usdt: number | null;
	expected_return: number | null;
	signal_age_ms: number | null;
	book_fetch_ms: number | null;
	process_ms: number | null;
	config_json: string | null;
	actual_price: number | null;
	actual_shares: number | null;
	actual_fee_usdt: number | null;
	actual_tx_hash: string | null;
	slippage_pct: number | null;
	actual_match_json: string | null;
}

export type SignalOutcome = "TRADED" | "SKIPPED" | "REJECTED" | "FAILED";

export interface SignalRecord {
	candle_open_ts?: number | null;
	snapshot_seconds?: number | null;
	direction?: string | null;
	probability_up?: number | null;
	confidence?: number | null;
	model_type?: string | null;
	price_usdt?: number | null;
	snapshot_price_usdt?: number | null;
	candle_open_price?: number | null;
	outcome: SignalOutcome;
	reason?: string | null;
	order_row_id?: string | null;
	dry_run?: boolean | null;
	market_id?: string | null;
	market_ends_at?: string | null;
	amount_usdt?: number | null;
	entry_price?: number | null;
	net_shares?: number | null;
	fee_usdt?: number | null;
	expected_return?: number | null;
}

export interface DbSignal extends Required<Omit<SignalRecord, "dry_run">> {
	id: string;
	created_at: string;
	dry_run: number | null;
	shadow_status: string | null;
	shadow_net_pnl: number | null;
	shadow_resolved_at: string | null;
	order_result_status?: string | null;
	order_net_pnl_usdt?: string | null;
	order_resolved_at?: string | null;
}

export interface ShadowStatRow {
	win_rate_pct: number | null;
	rule: string;
	skipped: number;
	settled: number;
	wins: number;
	losses: number;
	net_pnl: number;
}

export interface SignalStats {
	byOutcome: Array<{ outcome: string; count: number }>;
	shadow: ShadowStatRow[];
}

export interface DashboardOverview {
	totalOrders: number;
	totalUsdt: number;
	upCount: number;
	downCount: number;
}

export interface PaperTradeStats {
	total: number;
	pending: number;
	wins: number;
	losses: number;
	pushes: number;
	totalInvested: number;
	totalGrossPayout: number;
	totalFees: number;
	totalNetPnl: number;
	avgRoiPct: number;
	winRate: number;
}

export interface DbLog {
	id: number;
	ts: string;
	created_at: string;
	tag: string;
	message: string;
	data: string | null;
	ref: string | null;
	dry_run: number | null;
	candle_open_ts: number | null;
	snapshot_seconds: number | null;
}

export interface CalibrationRow {
	mean_confidence: number;
	brier_score: number;
	bucket: number;
	trades: number;
	wins: number;
	win_rate: number;
	avg_entry: number | null;
	net_pnl: number;
}

export interface PendingSettlement {
	id: string;
	dry_run: number;
	order_hash: string;
	market_id: string;
	direction: string;
	shares_bought: string;
	fee_usdt: string | null;
	order_amount_usdt: string;
	market_ends_at: string;
	candle_open_ts: number;
	entry_price_per_share: string | null;
	config_json: string | null;
}

export interface PendingExitMonitor {
	id: string;
	dry_run: number;
	market_id: string;
	direction: string;
	shares_bought: string;
	fee_usdt: string | null;
	order_amount_usdt: string;
	market_ends_at: string;
	candle_open_ts: number;
	candle_open_price: number | null;
	signal_price_btc: number | null;
}

export interface ActualFill {
	actual_price: number;
	actual_shares: number;
	actual_fee_usdt: number;
	actual_tx_hash: string | null;
	slippage_pct: number;
	actual_match_json: string;
}

export interface DirectionalPerfRow {
	direction: string;
	signals: number;
	won: number;
	lost: number;
	pnl: number | null;
}

export interface DailyStopRow {
	date: string;
	stop_at_trade: number | null;
	stop_time_utc: string | null;
	stop_reason: "PROFIT" | "LOSS" | null;
	peak_pnl: number;
	lowest_pnl: number;
	end_pnl: number;
	total_trades: number;
	pnl_if_stopped: number;
}

export interface DailySummaryRow {
	gross_win: number;
	gross_loss: number;
	profit_factor: number | null;
	date: string;
	trades: number;
	wins: number;
	losses: number;
	total_pnl: number | null;
	filled_usdt: number | null;
	roi: number | null;
}

export interface PendingShadow {
	id: string;
	candle_open_ts: number | null;
	direction: string;
	market_id: string;
	market_ends_at: string;
	amount_usdt: number;
	net_shares: number;
	dry_run: number | null;
}

export interface HourlyPerfRow {
	hour: number;
	trades: number;
	wins: number;
	losses: number;
	win_rate: number | null;
	net_pnl: number;
	p_value: number | null;
}

export interface EntryPriceBucketRow {
	entry: number;
	trades: number;
	wins: number;
	net_pnl: number;
}

export interface EdgeBucketRow {
	edge_bucket: string;
	trades: number;
	wins: number;
	net_pnl: number;
}
