import { log } from "../../lib/logger";
import { fetchOrders } from "../../lib/predict-api";

export async function handlePredictOrders(url: URL): Promise<Response> {
	const raw = url.searchParams.get("status") ?? "OPEN";
	const status = raw === "FILLED" ? "FILLED" : "OPEN";
	const cursor = url.searchParams.get("cursor") ?? undefined;

	log("GET /api/predict-orders", `status=${status}`);

	try {
		const result = await fetchOrders(status, cursor);
		return Response.json({ success: true, ...result });
	} catch (err) {
		const message =
			err instanceof Error ? err.message : "Failed to fetch Predict.fun orders";
		log("GET /api/predict-orders", "Error", { error: message });
		return Response.json({ success: false, error: message }, { status: 502 });
	}
}
