import type { AppConfig } from "../../config/AppConfig";
import type { ExecutionMode } from "../../domain/TradingIdentity";
import type { SizingStatsCache } from "./SizingStatsCache";

export interface SizingCalibrationRow {
	bucket: number;
	trades: number;
	win_rate: number;
}

export interface SizingHourRow {
	hour: number;
	trades: number;
	net_pnl: number;
}

export interface SizingInput {
	confidence: number;
	hourUtc: number;
	calibration: SizingCalibrationRow[];
	hourly: SizingHourRow[];
	min: number;
	max: number;
}

const BEST_HOURS_N = 3;
const MIN_HOUR_TRADES = 5;
const OFF_HOUR_FACTOR = 0.5;
const WR_FLOOR = 0.7;
const WR_CEIL = 0.95;

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

export class PositionSizer {
	constructor(
		private readonly config: AppConfig,
		private readonly statsCache: SizingStatsCache,
	) {}

	decideAmount(input: SizingInput): string {
		const { confidence, hourUtc, calibration, hourly, min, max } = input;

		const bucket = calibration
			.filter((r) => r.bucket <= confidence + 1e-9)
			.sort((a, b) => b.bucket - a.bucket)[0];
		const winRate = bucket?.win_rate ?? 0;

		const bestHours = new Set(
			hourly
				.filter((h) => h.trades >= MIN_HOUR_TRADES)
				.sort((a, b) => b.net_pnl - a.net_pnl)
				.slice(0, BEST_HOURS_N)
				.map((h) => h.hour),
		);
		const hourFactor = bestHours.has(hourUtc) ? 1 : OFF_HOUR_FACTOR;

		const wrScore = clamp01((winRate - WR_FLOOR) / (WR_CEIL - WR_FLOOR));
		const raw = min + (max - min) * wrScore * hourFactor;
		const clamped = Math.min(max, Math.max(min, raw));
		const onGrid = Math.floor(clamped * 100 + 1e-9) / 100;

		return Math.max(min, onGrid).toFixed(2);
	}

	async chooseOrderAmount(
		mode: ExecutionMode,
		confidence: number,
		candleOpenTs: number,
	): Promise<string> {
		const s = await this.statsCache.getStats(mode);
		return this.decideAmount({
			confidence,
			hourUtc: new Date(candleOpenTs).getUTCHours(),
			calibration: s.calibration,
			hourly: s.hourly,
			min: this.config.orderAmountMinUsdt,
			max: this.config.orderAmountMaxUsdt,
		});
	}
}
