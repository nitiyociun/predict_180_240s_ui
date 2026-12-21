import type { AppConfig } from "../../config/AppConfig";
import type {
	CalibrationRow,
	DbLog,
	DbOrder,
	DbSignal,
	PaperTradeStats,
	SignalStats,
} from "../../domain/types";
import type {
	IAnalyticsRepository,
	ILogRepository,
	IOrderRepository,
	ISignalRepository,
	TradeTableFilters,
} from "../db/interfaces";
import {
	type FeedPageResult,
	IncrementalFeedCache,
} from "./IncrementalFeedCache";

export interface LogsQuery {
	page: number;
	pageSize: number;
	tag?: string;
	search?: string;
	ref?: string;
	dryRun: boolean | null;
	symbol?: string;
	strategy?: string;
}

export interface SignalsQuery {
	page: number;
	pageSize: number;
	outcome?: string;
	dryRun: boolean | null;
	symbol?: string;
	strategy?: string;
}

export interface TradesQuery {
	page: number;
	pageSize: number;
	dryRun: boolean;
	symbol?: string;
	strategy?: string;
}

export interface TradesCacheMeta {
	stats: PaperTradeStats;
	calibration: CalibrationRow[];
}

function modeLabel(dryRun: boolean | null): string {
	return dryRun === true ? "dry_run" : dryRun === false ? "live" : "all";
}

function compareStringDesc(a: string, b: string): number {
	return a < b ? 1 : a > b ? -1 : 0;
}

export class ApiCacheService {
	private readonly logsCache = new IncrementalFeedCache<DbLog, string[]>(100);
	private readonly signalsCache = new IncrementalFeedCache<
		DbSignal,
		SignalStats
	>(50, 500, 15_000);
	private readonly tradesCache = new IncrementalFeedCache<
		DbOrder,
		TradesCacheMeta
	>(20, 500, 15_000);

	constructor(
		private readonly config: AppConfig,
		private readonly logRepo: ILogRepository,
		private readonly signalRepo: ISignalRepository,
		private readonly orderRepo: IOrderRepository,
		private readonly analyticsRepo: IAnalyticsRepository,
	) {}

	async getLogsPage(q: LogsQuery): Promise<FeedPageResult<DbLog, string[]>> {
		const mode = modeLabel(q.dryRun);
		const symbol = (q.symbol || this.config.symbol).toUpperCase();
		const strategy = q.strategy || this.config.seriesSlug;
		const key = `logs:${mode}:${symbol}:${strategy}:tag=${q.tag ?? "*"}:q=${q.search ?? "*"}:ref=${q.ref ?? "*"}`;

		return this.logsCache.getPage(key, q.page, q.pageSize, {
			getId: (row) => row.id,
			compareDesc: (a, b) => b.id - a.id,
			fetchInitial: async (limit) => {
				const [{ rows, total }, tags] = await Promise.all([
					this.logRepo.getLogs(limit, 0, q.tag, q.search, q.ref, q.dryRun),
					this.logRepo.getLogTags(q.dryRun),
				]);
				return { rows, total, meta: tags };
			},
			fetchNewer: (head, deltaLimit) =>
				this.logRepo.getLogsNewerThan(
					head.id,
					q.tag,
					q.search,
					q.ref,
					q.dryRun,
					deltaLimit,
				),
			fetchOlder: (tail, limit) =>
				this.logRepo.getLogsBefore(
					tail.id,
					limit,
					q.tag,
					q.search,
					q.ref,
					q.dryRun,
				),
			fetchMeta: async (prevMeta, hasNewRows) =>
				hasNewRows ? this.logRepo.getLogTags(q.dryRun) : prevMeta,
		});
	}

	async getSignalsPage(
		q: SignalsQuery,
	): Promise<FeedPageResult<DbSignal, SignalStats>> {
		const mode = modeLabel(q.dryRun);
		const symbol = (q.symbol || this.config.symbol).toUpperCase();
		const strategy = q.strategy || this.config.seriesSlug;
		const key = `signals:${mode}:${symbol}:${strategy}:outcome=${q.outcome ?? "*"}`;

		return this.signalsCache.getPage(key, q.page, q.pageSize, {
			getId: (row) => row.id,
			compareDesc: (a, b) =>
				compareStringDesc(a.created_at, b.created_at) ||
				compareStringDesc(a.id, b.id),
			fetchInitial: async (limit) => {
				const [{ rows, total }, stats] = await Promise.all([
					this.signalRepo.getSignals(limit, 0, q.outcome, q.dryRun),
					this.signalRepo.getSignalStats(q.dryRun),
				]);
				return { rows, total, meta: stats };
			},
			fetchNewer: (head, deltaLimit) =>
				this.signalRepo.getSignalsNewerThan(
					head.created_at,
					q.outcome,
					q.dryRun,
					deltaLimit,
				),
			fetchOlder: (tail, limit) =>
				this.signalRepo.getSignalsBefore(
					tail.created_at,
					limit,
					q.outcome,
					q.dryRun,
				),
			fetchMeta: async (prevMeta, hasNewRows) =>
				hasNewRows ? this.signalRepo.getSignalStats(q.dryRun) : prevMeta,
		});
	}

	async getTradesPage(
		q: TradesQuery,
	): Promise<FeedPageResult<DbOrder, TradesCacheMeta>> {
		const mode = modeLabel(q.dryRun);
		const symbol = (q.symbol || this.config.symbol).toUpperCase();
		const strategy = q.strategy || this.config.seriesSlug;
		const key = `trades:${mode}:${symbol}:${strategy}`;

		return this.tradesCache.getPage(key, q.page, q.pageSize, {
			getId: (row) => row.id,
			compareDesc: (a, b) =>
				compareStringDesc(a.created_at, b.created_at) ||
				compareStringDesc(a.id, b.id),
			fetchInitial: async (limit) => {
				const [rows, total, stats, calibration] = await Promise.all([
					this.orderRepo.getTrades(q.dryRun, limit, 0),
					this.orderRepo.getTradeCount(q.dryRun),
					this.orderRepo.getTradeStats(q.dryRun),
					this.analyticsRepo.getCalibration(q.dryRun),
				]);
				return { rows, total, meta: { stats, calibration } };
			},
			fetchNewer: (head, deltaLimit) =>
				this.orderRepo.getTradesNewerThan(
					q.dryRun,
					head.created_at,
					deltaLimit,
				),
			fetchOlder: (tail, limit) =>
				this.orderRepo.getTradesBefore(q.dryRun, tail.created_at, limit),
			fetchMeta: async (prevMeta, hasNewRows) => {
				if (!hasNewRows) return prevMeta;
				const [stats, calibration] = await Promise.all([
					this.orderRepo.getTradeStats(q.dryRun),
					this.analyticsRepo.getCalibration(q.dryRun),
				]);
				return { stats, calibration };
			},
		});
	}

	async getFilteredTradesPage(
		dryRun: boolean,
		page: number,
		pageSize: number,
		filters: TradeTableFilters,
	): Promise<FeedPageResult<DbOrder, TradesCacheMeta>> {
		const offset = page * pageSize;
		const [result, stats, calibration] = await Promise.all([
			this.orderRepo.getTradesFiltered(dryRun, pageSize, offset, filters),
			this.orderRepo.getTradeStats(dryRun),
			this.analyticsRepo.getCalibration(dryRun),
		]);
		return {
			rows: result.rows,
			total: result.total,
			meta: { stats, calibration },
		};
	}

	invalidateLogs(): void {
		this.logsCache.invalidateAll();
	}

	invalidateSignals(dryRun?: boolean | null): void {
		if (dryRun === undefined || dryRun === null) {
			this.signalsCache.invalidateAll();
			return;
		}
		this.signalsCache.invalidateByPrefix(`signals:${modeLabel(dryRun)}:`);
		this.signalsCache.invalidateByPrefix("signals:all:");
	}

	invalidateTrades(dryRun?: boolean | null): void {
		if (dryRun === undefined || dryRun === null) {
			this.tradesCache.invalidateAll();
			return;
		}
		this.tradesCache.invalidateByPrefix(`trades:${modeLabel(dryRun)}:`);
	}
}
