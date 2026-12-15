import { parsePythonPrediction } from "../../domain/PythonPredictionPayload";
import type {
	LivePredictionPayload,
	PythonPredictionPayload,
} from "../../domain/types";
import type { AppLogger } from "../../infrastructure/logging/AppLogger";
import type { OrderService } from "../../trading/OrderService";
import type { BearerAuth } from "../auth/BearerAuth";

export class OrderController {
	constructor(
		private readonly auth: BearerAuth,
		private readonly orderService: OrderService,
		private readonly logger: AppLogger,
	) {}

	async handle(req: Request, ip: string): Promise<Response> {
		const receivedAt = Date.now();

		if (!this.auth.isConfigured) {
			const error =
				"Webhook disabled: configure API_TOKEN to enable POST /order.";
			this.logger.warn("POST /order", error, { ip });
			return Response.json({ success: false, error }, { status: 503 });
		}

		if (!this.auth.isAuthorized(req)) {
			this.logger.log("POST /order", "Rejected — invalid or missing token", {
				ip,
			});
			return Response.json(
				{ success: false, error: "Unauthorized" },
				{ status: 401 },
			);
		}

		let body: unknown;
		try {
			body = await req.json();
		} catch {
			this.logger.log("POST /order", "Rejected — invalid JSON body", { ip });
			return Response.json(
				{ success: false, error: "Invalid JSON body" },
				{ status: 400 },
			);
		}
		if (
			body &&
			typeof body === "object" &&
			!Array.isArray(body) &&
			(body as Record<string, unknown>).event === "live_prediction.created" &&
			("predictions_by_model" in body || "models" in body)
		) {
			let prediction: PythonPredictionPayload;
			try {
				prediction = parsePythonPrediction(body);
			} catch (error) {
				const message =
					error instanceof Error ? error.message : "Invalid prediction payload";
				this.logger.log("POST /order", "Rejected — invalid model predictions", {
					ip,
					error: message,
				});
				return Response.json(
					{ success: false, error: message },
					{ status: 422 },
				);
			}
			const result = await this.orderService.processMultiModelPrediction(
				prediction,
				ip,
				receivedAt,
			);
			return Response.json(result.body, { status: result.status });
		}

		const result = await this.orderService.processSignal(
			body as LivePredictionPayload,
			ip,
			receivedAt,
		);
		return Response.json(result.body, { status: result.status });
	}
}
