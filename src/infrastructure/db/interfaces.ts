import type {
	ActualFill,
	CalibrationRow,
	DailyStopRow,
	DailySummaryRow,
	DashboardOverview,
	DbLog,
	DbOrder,
	DbSignal,
	DirectionalPerfRow,
	EdgeBucketRow,
	EntryPriceBucketRow,
	HourlyPerfRow,
	OrderRecord,
	PaperTradeStats,
	PendingExitMonitor,
	PendingSettlement,
	PendingShadow,
	SignalRecord,
	SignalStats,
} from "../../domain/types";

export interface IOrderRepository {
	insertOrder(record: OrderRecord): Promise<string>;
	updateActualFill(id: string, f: ActualFill): Promise<void>;
	settleOrder(
		id: string,
		result_status: string,
		resolved_outcome: string,
		gross_payout_usdt: string,
		fee_usdt: string,
		net_pnl_usdt: string,
		roi_pct: string,
	): Promise<void>;
	hasOrderForCandle(candleOpenTs: number, dryRun: boolean): Promise<boolean>;
	getOrders(
		limit?: number,
		offset?: number,
		dryRun?: boolean | null,
	): Promise<DbOrder[]>;
	getOrdersForCandle(candleOpenTs: number, limit?: number): Promise<DbOrder[]>;
	getOrderCount(dryRun?: boolean | null): Promise<number>;
	getTrades(
		dryRun: boolean,
		limit?: number,
		offset?: number,
	): Promise<DbOrder[]>;
	getTradesFiltered(
		dryRun: boolean,
		limit: number,
		offset: number,
		filters: TradeTableFilters,
	): Promise<{ rows: DbOrder[]; total: number }>;
	getTradesNewerThan(
		dryRun: boolean,
		sinceCreatedAt: string,
		limit?: number,
	): Promise<DbOrder[]>;
	getTradesBefore(
		dryRun: boolean,
		beforeCreatedAt: string,
		limit: number,
	): Promise<DbOrder[]>;
	getTradeCount(dryRun: boolean): Promise<number>;
	getTradeStats(dryRun: boolean): Promise<PaperTradeStats>;
	getPendingSettlements(): Promise<PendingSettlement[]>;
	getOrderSettlementState(id: string): Promise<{
		result_status: string | null;
	} | null>;
	getPendingExitMonitors(): Promise<PendingExitMonitor[]>;
	getOverview(dryRun?: boolean): Promise<DashboardOverview>;
}

export type TradeTableFilters = {
	snapshotSeconds?: 180 | 240;
	direction?: "UP" | "DOWN";
	resultStatus?: "OPEN" | "WIN" | "LOSS" | "PUSH" | "EXITED" | "UNFILLED";
};

export interface ISignalRepository {
	insertSignal(record: SignalRecord): Promise<string>;
	getSignals(
		limit: number,
		offset: number,
		outcome?: string,
		dryRun?: boolean | null,
	): Promise<{ rows: DbSignal[]; total: number }>;
	getSignalsForCandle(
		candleOpenTs: number,
		limit?: number,
	): Promise<DbSignal[]>;
	getSignalsNewerThan(
		sinceCreatedAt: string,
		outcome?: string,
		dryRun?: boolean | null,
		limit?: number,
	): Promise<DbSignal[]>;
	getSignalsBefore(
		beforeCreatedAt: string,
		limit: number,
		outcome?: string,
		dryRun?: boolean | null,
	): Promise<DbSignal[]>;
	getSignalStats(dryRun?: boolean | null): Promise<SignalStats>;
	getPendingShadows(): Promise<PendingShadow[]>;
	updateShadowQuote(
		id: string,
		quote: Pick<
			SignalRecord,
			| "market_id"
			| "market_ends_at"
			| "amount_usdt"
			| "entry_price"
			| "net_shares"
			| "fee_usdt"
			| "expected_return"
		>,
	): Promise<void>;
	settleShadow(id: string, status: string, pnl: number): Promise<void>;
}

export interface ILogRepository {
	startPruneSchedule(): void;
	stopPruneSchedule(): void;
	insertLog(
		ts: string,
		tag: string,
		message: string,
		data: string | null,
		ref?: string | null,
		dryRun?: boolean | null,
		candleOpenTs?: number | null,
		snapshotSeconds?: number | null,
	): Promise<void>;
	pruneLogs(): Promise<void>;
	getLogTags(dryRun?: boolean | null): Promise<string[]>;
	getLogs(
		limit: number,
		offset: number,
		tag?: string,
		search?: string,
		ref?: string,
		dryRun?: boolean | null,
	): Promise<{ rows: DbLog[]; total: number }>;
	getLogsForCandle(candleOpenTs: number, limit?: number): Promise<DbLog[]>;
	getLogsNewerThan(
		afterId: number,
		tag?: string,
		search?: string,
		ref?: string,
		dryRun?: boolean | null,
		limit?: number,
	): Promise<DbLog[]>;
	getLogsBefore(
		beforeId: number,
		limit: number,
		tag?: string,
		search?: string,
		ref?: string,
		dryRun?: boolean | null,
	): Promise<DbLog[]>;
}

export interface IAnalyticsRepository {
	getCalibration(dryRun: boolean, sinceMs?: number): Promise<CalibrationRow[]>;
	getDirectionalPerformance(dryRun: boolean): Promise<DirectionalPerfRow[]>;
	getDailySummary(dryRun: boolean): Promise<DailySummaryRow[]>;
	getDailyStops(
		dryRun: boolean,
		amount: number,
		multiplier: number,
	): Promise<DailyStopRow[]>;
	getTotalSettledCount(dryRun: boolean): Promise<number>;
	getHourlyPerformance(
		dryRun: boolean,
		sinceMs?: number,
	): Promise<HourlyPerfRow[]>;
	getEntryPriceBreakdown(dryRun: boolean): Promise<EntryPriceBucketRow[]>;
	getEdgeBreakdown(dryRun: boolean): Promise<EdgeBucketRow[]>;
}
