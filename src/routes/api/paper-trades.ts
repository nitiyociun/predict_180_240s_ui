import {
	getPaperOrderCount,
	getPaperOrders,
	getPaperTradeStats,
} from "../../lib/db";
import { log } from "../../lib/logger";

const PAGE_SIZE = 20;

export function handlePaperTradesApi(url: URL): Response {
	const page = Math.max(0, Number(url.searchParams.get("page") ?? "0"));
	const offset = page * PAGE_SIZE;

	try {
		const stats = getPaperTradeStats();
		const trades = getPaperOrders(PAGE_SIZE, offset);
		const total = getPaperOrderCount();

		log(
			"GET /api/paper-trades",
			`page=${page} returned ${trades.length} records`,
		);

		return Response.json({
			success: true,
			stats,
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
			err instanceof Error ? err.message : "Failed to load paper trades";
		log("GET /api/paper-trades", "Error", { error: message });
		return Response.json({ success: false, error: message }, { status: 500 });
	}
}
