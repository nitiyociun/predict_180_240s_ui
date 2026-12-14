import type { AppConfig } from "../../config/AppConfig";
import type { IOrderRepository } from "../../infrastructure/db/interfaces";
import type { AppLogger } from "../../infrastructure/logging/AppLogger";

const PAGE_SIZE = 20;

export class DashboardController {
	constructor(
		private readonly config: AppConfig,
		private readonly orderRepo: IOrderRepository,
		private readonly logger: AppLogger,
	) {}

	async handle(url: URL): Promise<Response> {
		const page = Math.max(0, Number(url.searchParams.get("page") ?? "0"));
		const offset = page * PAGE_SIZE;

		try {
			const overview = await this.orderRepo.getOverview(false);
			const orders = await this.orderRepo.getOrders(PAGE_SIZE, offset);
			const total = await this.orderRepo.getOrderCount();

			this.logger.log(
				"GET /api/dashboard",
				`page=${page} returned ${orders.length} records`,
			);

			return Response.json({
				success: true,
				overview,
				orders,
				seriesSlug: this.config.seriesSlug,
				pagination: {
					page,
					limit: PAGE_SIZE,
					total,
					pages: Math.ceil(total / PAGE_SIZE),
				},
			});
		} catch (err) {
			const message =
				err instanceof Error ? err.message : "Failed to load dashboard data";
			this.logger.log("GET /api/dashboard", "Error", { error: message });
			return Response.json({ success: false, error: message }, { status: 500 });
		}
	}
}
