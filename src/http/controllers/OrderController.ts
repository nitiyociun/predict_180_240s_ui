import type { LivePredictionPayload } from "../../domain/types";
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

		if (!this.auth.isAuthorized(req)) {
			this.logger.log("POST /order", "Rejected — invalid or missing token", {
				ip,
			});
			return Response.json(
				{ success: false, error: "Unauthorized" },
				{ status: 401 },
			);
		}

		let body: LivePredictionPayload;
		try {
			body = (await req.json()) as LivePredictionPayload;
		} catch {
			this.logger.log("POST /order", "Rejected — invalid JSON body", { ip });
			return Response.json(
				{ success: false, error: "Invalid JSON body" },
				{ status: 400 },
			);
		}

		const result = await this.orderService.processSignal(body, ip, receivedAt);
		return Response.json(result.body, { status: result.status });
	}
}
