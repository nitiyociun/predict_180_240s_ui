import type { ApiCacheService } from "../../infrastructure/cache/ApiCacheService";
import type { TradeTableFilters } from "../../infrastructure/db/interfaces";
import type { AppLogger } from "../../infrastructure/logging/AppLogger";

const PAGE_SIZE = 50;

export class TradesController {
	constructor(
		private readonly cache: ApiCacheService,
		private readonly logger: AppLogger,
	) {}

	async handle(url: URL, dryRun: boolean): Promise<Response> {
		const route = dryRun ? "GET /api/paper-trades" : "GET /api/live-trades";
		const page = Math.max(0, Number(url.searchParams.get("page") ?? "0"));
		const symbol = url.searchParams.get("symbol") || undefined;
		const strategy = url.searchParams.get("strategy") || undefined;
		const snapshot = url.searchParams.get("snapshot");
		const direction = url.searchParams.get("direction");
		const resultStatus = url.searchParams.get("result");
		if (snapshot && snapshot !== "180" && snapshot !== "240") {
			return Response.json(
				{ success: false, error: "Invalid snapshot filter." },
				{ status: 400 },
			);
		}
		if (direction && direction !== "UP" && direction !== "DOWN") {
			return Response.json(
				{ success: false, error: "Invalid direction filter." },
				{ status: 400 },
			);
		}
		const validResults = ["OPEN", "WIN", "LOSS", "PUSH", "EXITED", "UNFILLED"];
		if (resultStatus && !validResults.includes(resultStatus)) {
			return Response.json(
				{ success: false, error: "Invalid result filter." },
				{ status: 400 },
			);
		}
		const filters: TradeTableFilters = {
			...(snapshot ? { snapshotSeconds: Number(snapshot) as 180 | 240 } : {}),
			...(direction ? { direction: direction as "UP" | "DOWN" } : {}),
			...(resultStatus
				? { resultStatus: resultStatus as TradeTableFilters["resultStatus"] }
				: {}),
		};

		try {
			const query = { page, pageSize: PAGE_SIZE, dryRun, symbol, strategy };
			const { rows, total, meta } =
				snapshot || direction || resultStatus
					? await this.cache.getFilteredTradesPage(
							dryRun,
							page,
							PAGE_SIZE,
							filters,
						)
					: await this.cache.getTradesPage(query);

			this.logger.log(route, `page=${page} returned ${rows.length} records`);

			return Response.json({
				success: true,
				stats: meta.stats,
				calibration: meta.calibration,
				trades: rows,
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
			this.logger.log(route, "Error", { error: message });
			return Response.json({ success: false, error: message }, { status: 500 });
		}
	}
}
