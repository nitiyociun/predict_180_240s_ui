import type { ExecutionMode } from "../../domain/TradingIdentity";
import type { CalibrationRow, HourlyPerfRow } from "../../domain/types";
import type { IAnalyticsRepository } from "../../infrastructure/db/interfaces";
import type { AppLogger } from "../../infrastructure/logging/AppLogger";

export const SIZING_REFRESH_INTERVAL_MS = 3 * 60 * 60_000; // 3 hours
const WINDOW_MS = 30 * 24 * 60 * 60_000;

export interface StatsSnapshot {
	loadedAt: number;
	calibration: CalibrationRow[];
	hourly: HourlyPerfRow[];
}

export class SizingStatsCache {
	private readonly snapshots = new Map<ExecutionMode, StatsSnapshot>();
	private readonly inFlight = new Map<ExecutionMode, Promise<StatsSnapshot>>();

	constructor(
		private readonly analyticsRepo: IAnalyticsRepository,
		private readonly logger?: AppLogger,
		private readonly refreshIntervalMs = SIZING_REFRESH_INTERVAL_MS,
	) {}

	async warmUp(mode: ExecutionMode): Promise<void> {
		try {
			await this.refresh(mode);
		} catch (err) {
			this.logger?.warn("SIZING", "Initial sizing stats warm-up failed", {
				mode,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	async getStats(
		mode: ExecutionMode,
		now = Date.now(),
	): Promise<StatsSnapshot> {
		const cached = this.snapshots.get(mode);
		if (cached && now - cached.loadedAt < this.refreshIntervalMs) {
			return cached;
		}
		return this.refresh(mode, now);
	}

	async refresh(mode: ExecutionMode, now = Date.now()): Promise<StatsSnapshot> {
		const pending = this.inFlight.get(mode);
		if (pending) return pending;

		const run = this.loadSnapshot(mode, now).finally(() => {
			this.inFlight.delete(mode);
		});
		this.inFlight.set(mode, run);
		return run;
	}

	invalidate(mode?: ExecutionMode): void {
		if (mode) {
			this.snapshots.delete(mode);
			return;
		}
		this.snapshots.clear();
	}

	private async loadSnapshot(
		mode: ExecutionMode,
		now: number,
	): Promise<StatsSnapshot> {
		const cached = this.snapshots.get(mode);
		const dryRun = mode === "dry_run";
		const since = now - WINDOW_MS;

		try {
			const [calibration, hourly] = await Promise.all([
				this.analyticsRepo.getCalibration(dryRun, since),
				this.analyticsRepo.getHourlyPerformance(dryRun, since),
			]);
			const fresh: StatsSnapshot = {
				loadedAt: now,
				calibration,
				hourly,
			};
			this.snapshots.set(mode, fresh);
			return fresh;
		} catch (err) {
			if (!cached) throw err;
			this.logger?.warn(
				"SIZING",
				"Sizing stats refresh failed — returning stale cache",
				{
					mode,
					staleAgeMs: now - cached.loadedAt,
					error: err instanceof Error ? err.message : String(err),
				},
			);
			return cached;
		}
	}
}
