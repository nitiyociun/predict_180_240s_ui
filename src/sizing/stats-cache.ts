import { config } from "../lib/config";
import { getCalibration, getHourlyPerformance } from "../lib/db";

const TTL_MS = 15 * 60_000;
const WINDOW_MS = 30 * 24 * 60 * 60_000;

type Calibration = Awaited<ReturnType<typeof getCalibration>>;
type Hourly = Awaited<ReturnType<typeof getHourlyPerformance>>;

export interface StatsSnapshot {
	loadedAt: number;
	calibration: Calibration;
	hourly: Hourly;
}

let snapshot: StatsSnapshot | null = null;

export async function sizingStats(now = Date.now()): Promise<StatsSnapshot> {
	if (snapshot && now - snapshot.loadedAt < TTL_MS) return snapshot;

	const since = now - WINDOW_MS;
	try {
		snapshot = {
			loadedAt: now,
			calibration: await getCalibration(config.dryRun, since),
			hourly: await getHourlyPerformance(config.dryRun, since),
		};
	} catch (err) {
		if (!snapshot) throw err;
	}
	return snapshot as StatsSnapshot;
}
