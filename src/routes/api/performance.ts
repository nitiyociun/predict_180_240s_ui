import {
	getCalibration,
	getDailySummary,
	getDirectionalPerformance,
	getEdgeBreakdown,
	getEntryPriceBreakdown,
	getTotalSettledCount,
} from "../../lib/db";
import { log } from "../../lib/logger";

export async function handlePerformanceApi(url: URL): Promise<Response> {
	const dryRun = url.searchParams.get("mode") === "paper";

	try {
		const directional = await getDirectionalPerformance(dryRun);
		const daily = await getDailySummary(dryRun);
		const totalSettled = await getTotalSettledCount(dryRun);
		const calibration = await getCalibration(dryRun);
		const entryPrice = await getEntryPriceBreakdown(dryRun);
		const edge = await getEdgeBreakdown(dryRun);

		log(
			"GET /api/performance",
			`mode=${dryRun ? "paper" : "live"} returned ${daily.length} days`,
		);

		return Response.json({
			success: true,
			directional,
			daily,
			totalSettled,
			calibration,
			entryPrice,
			edge,
		});
	} catch (err) {
		const message =
			err instanceof Error ? err.message : "Failed to load performance data";
		log("GET /api/performance", "Error", { error: message });
		return Response.json({ success: false, error: message }, { status: 500 });
	}
}
