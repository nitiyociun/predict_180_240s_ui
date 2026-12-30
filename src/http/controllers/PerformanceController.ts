import type { IAnalyticsRepository } from "../../infrastructure/db/interfaces";
import type { AppLogger } from "../../infrastructure/logging/AppLogger";
import type { ExitPolicyRepository } from "../../trading/ExitPolicyComparison";

export class PerformanceController {
	constructor(
		private readonly analyticsRepo: IAnalyticsRepository,
		private readonly logger: AppLogger,
		private readonly exitPolicies: ExitPolicyRepository,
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

	async handleSection(url: URL, section: string): Promise<Response> {
		const dryRun = url.searchParams.get("mode") === "paper";
		const route = `GET /api/performance/${section}`;

		try {
			switch (section) {
				case "exit-policy":
					return Response.json({
						success: true,
						...(await this.exitPolicies.summary()),
					});
				case "summary":
					return Response.json({
						success: true,
						totalSettled: await this.analyticsRepo.getTotalSettledCount(dryRun),
					});
				case "directional":
					return Response.json({
						success: true,
						directional:
							await this.analyticsRepo.getDirectionalPerformance(dryRun),
					});
				case "daily-stops": {
					const amount = Number(url.searchParams.get("amount") ?? "1");
					const multiplier = Number(url.searchParams.get("multiplier") ?? "3");
					if (
						!Number.isFinite(amount * multiplier) ||
						amount <= 0 ||
						multiplier <= 0
					) {
						return Response.json(
							{
								success: false,
								error: "Amount and multiplier must be positive finite numbers",
							},
							{ status: 400 },
						);
					}
					return Response.json({
						success: true,
						amount,
						multiplier,
						rows: await this.analyticsRepo.getDailyStops(
							dryRun,
							amount,
							multiplier,
						),
					});
				}
				case "daily":
					return Response.json({
						success: true,
						daily: await this.analyticsRepo.getDailySummary(dryRun),
					});
				case "calibration":
					return Response.json({
						success: true,
						calibration: await this.analyticsRepo.getCalibration(dryRun),
					});
				case "entry-price":
					return Response.json({
						success: true,
						entryPrice: await this.analyticsRepo.getEntryPriceBreakdown(dryRun),
					});
				case "edge":
					return Response.json({
						success: true,
						edge: await this.analyticsRepo.getEdgeBreakdown(dryRun),
					});
				default:
					return Response.json(
						{ success: false, error: "Unknown performance section" },
						{ status: 404 },
					);
			}
		} catch (err) {
			const message =
				err instanceof Error ? err.message : "Failed to load performance data";
			this.logger.log(route, "Error", { error: message });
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
