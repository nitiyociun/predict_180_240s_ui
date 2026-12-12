import {
	getCalibration,
	getTradeCount,
	getTradeStats,
	getTrades,
} from "../../lib/db";
import { log } from "../../lib/logger";

const PAGE_SIZE = 50;

/** dryRun = true → paper trades, false → live trades. */
export async function handleTradesApi(
	url: URL,
	dryRun: boolean,
): Promise<Response> {
	const route = dryRun ? "GET /api/paper-trades" : "GET /api/live-trades";
	const page = Math.max(0, Number(url.searchParams.get("page") ?? "0"));

	try {
		const stats = await getTradeStats(dryRun);
		const trades = await getTrades(dryRun, PAGE_SIZE, page * PAGE_SIZE);
		const total = await getTradeCount(dryRun);

		log(route, `page=${page} returned ${trades.length} records`);

		return Response.json({
			success: true,
			stats,
			calibration: await getCalibration(dryRun),
			trades,
			pagination: {
				page,
				limit: PAGE_SIZE,
				total,
				pages: Math.ceil(total / PAGE_SIZE),
			},
		});
	} catch (err) {
		const message =
			err instanceof Error ? err.message : "Failed to load trades";
		log(route, "Error", { error: message });
		return Response.json({ success: false, error: message }, { status: 500 });
	}
}
