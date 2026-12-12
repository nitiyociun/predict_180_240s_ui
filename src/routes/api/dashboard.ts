import { config } from "../../lib/config";
import { getOrderCount, getOrders, getOverview } from "../../lib/db";
import { log } from "../../lib/logger";

const PAGE_SIZE = 20;

export async function handleDashboardApi(url: URL): Promise<Response> {
	const page = Math.max(0, Number(url.searchParams.get("page") ?? "0"));
	const offset = page * PAGE_SIZE;

	try {
		const overview = await getOverview();
		const orders = await getOrders(PAGE_SIZE, offset);
		const total = await getOrderCount();

		log("GET /api/dashboard", `page=${page} returned ${orders.length} records`);

		return Response.json({
			success: true,
			overview,
			orders,
			seriesSlug: config.seriesSlug,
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
		log("GET /api/dashboard", "Error", { error: message });
		return Response.json({ success: false, error: message }, { status: 500 });
	}
}
