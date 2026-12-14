import type { AppLogger } from "../../infrastructure/logging/AppLogger";
import type { PredictApiClient } from "../../infrastructure/predict/PredictApiClient";

export class PredictProxyController {
	constructor(
		private readonly predictApi: PredictApiClient,
		private readonly logger: AppLogger,
	) {}

	async handleOrders(url: URL): Promise<Response> {
		const raw = url.searchParams.get("status") ?? "OPEN";
		const status = raw === "FILLED" ? "FILLED" : "OPEN";
		const cursor = url.searchParams.get("cursor") ?? undefined;

		this.logger.log("GET /api/predict-orders", `status=${status}`);

		try {
			const result = await this.predictApi.fetchOrders(status, cursor);
			return Response.json({ success: true, ...result });
		} catch (err) {
			const message =
				err instanceof Error
					? err.message
					: "Failed to fetch Predict.fun orders";
			this.logger.log("GET /api/predict-orders", "Error", { error: message });
			return Response.json({ success: false, error: message }, { status: 502 });
		}
	}

	async handleMatches(url: URL): Promise<Response> {
		const cursor = url.searchParams.get("cursor") ?? undefined;

		this.logger.log("GET /api/predict-matches", "Fetching matches");

		try {
			const result = await this.predictApi.fetchMatches(cursor);
			return Response.json({ success: true, ...result });
		} catch (err) {
			const message =
				err instanceof Error
					? err.message
					: "Failed to fetch Predict.fun matches";
			this.logger.log("GET /api/predict-matches", "Error", { error: message });
			return Response.json({ success: false, error: message }, { status: 502 });
		}
	}
}
