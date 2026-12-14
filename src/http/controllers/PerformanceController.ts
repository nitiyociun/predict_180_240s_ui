import type { IAnalyticsRepository } from "../../infrastructure/db/interfaces";
import type { AppLogger } from "../../infrastructure/logging/AppLogger";

export class PerformanceController {
	constructor(
		private readonly analyticsRepo: IAnalyticsRepository,
		private readonly logger: AppLogger,
	) {}

	async handlePerformance(url: URL): Promise<Response> {
		const dryRun = url.searchParams.get("mode") === "paper";

		try {
			const directional =
				await this.analyticsRepo.getDirectionalPerformance(dryRun);
			const daily = await this.analyticsRepo.getDailySummary(dryRun);
			const totalSettled =
				await this.analyticsRepo.getTotalSettledCount(dryRun);
			const calibration = await this.analyticsRepo.getCalibration(dryRun);
			const entryPrice =
				await this.analyticsRepo.getEntryPriceBreakdown(dryRun);
			const edge = await this.analyticsRepo.getEdgeBreakdown(dryRun);

			this.logger.log(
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
			this.logger.log("GET /api/performance", "Error", { error: message });
			return Response.json({ success: false, error: message }, { status: 500 });
		}
	}

	async handleHourlyPerformance(url: URL): Promise<Response> {
		const dryRun = url.searchParams.get("mode") === "paper";

		try {
			const rows = await this.analyticsRepo.getHourlyPerformance(dryRun);
			return Response.json({ success: true, rows });
		} catch (err) {
			const message =
				err instanceof Error
					? err.message
					: "Failed to load hourly performance";
			return Response.json({ success: false, error: message }, { status: 500 });
		}
	}
}
