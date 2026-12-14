import type { AppConfig } from "../config/AppConfig";
import type { AppLogger } from "../infrastructure/logging/AppLogger";
import type { DashboardController } from "./controllers/DashboardController";
import type { HomeController } from "./controllers/HomeController";
import type { LogsController } from "./controllers/LogsController";
import type { OrderController } from "./controllers/OrderController";
import type { PerformanceController } from "./controllers/PerformanceController";
import type { PredictProxyController } from "./controllers/PredictProxyController";
import type { SignalsController } from "./controllers/SignalsController";
import type { TradesController } from "./controllers/TradesController";

export interface HttpControllers {
	home: HomeController;
	order: OrderController;
	dashboard: DashboardController;
	trades: TradesController;
	performance: PerformanceController;
	signals: SignalsController;
	logs: LogsController;
	predictProxy: PredictProxyController;
}

export class HttpServer {
	private server: ReturnType<typeof Bun.serve> | null = null;

	constructor(
		private readonly config: AppConfig,
		private readonly controllers: HttpControllers,
		private readonly logger: AppLogger,
	) {}

	start(): number {
		this.server = Bun.serve({
			hostname: "0.0.0.0",
			port: this.config.port,
			fetch: async (req, server) => {
				const { method, url } = req;
				const parsed = new URL(url);
				const { pathname } = parsed;
				const ip = server.requestIP(req)?.address ?? "unknown";

				if (method === "GET" && pathname === "/") {
					return this.controllers.home.handle();
				}

				if (
					method === "GET" &&
					(pathname.endsWith(".css") || pathname.endsWith(".js"))
				) {
					const file = Bun.file(`public${pathname}`);
					if (await file.exists()) {
						const ext = pathname.endsWith(".css")
							? "text/css"
							: "application/javascript";
						return new Response(file, { headers: { "Content-Type": ext } });
					}
				}

				if (method === "POST" && pathname === "/order") {
					return this.controllers.order.handle(req, ip);
				}
				if (method === "GET" && pathname === "/api/dashboard") {
					return this.controllers.dashboard.handle(parsed);
				}
				if (method === "GET" && pathname === "/api/predict-orders") {
					return this.controllers.predictProxy.handleOrders(parsed);
				}
				if (method === "GET" && pathname === "/api/predict-matches") {
					return this.controllers.predictProxy.handleMatches(parsed);
				}
				if (method === "GET" && pathname === "/api/signals") {
					return this.controllers.signals.handle(parsed);
				}
				if (method === "GET" && pathname === "/api/logs") {
					return this.controllers.logs.handle(parsed);
				}
				if (method === "GET" && pathname === "/api/paper-trades") {
					return this.controllers.trades.handle(parsed, true);
				}
				if (method === "GET" && pathname === "/api/live-trades") {
					return this.controllers.trades.handle(parsed, false);
				}
				if (method === "GET" && pathname === "/api/performance") {
					return this.controllers.performance.handlePerformance(parsed);
				}
				if (method === "GET" && pathname === "/api/hourly-performance") {
					return this.controllers.performance.handleHourlyPerformance(parsed);
				}

				this.logger.log("404", `${method} ${pathname}`, { ip });
				return Response.json(
					{ success: false, error: "Not found" },
					{ status: 404 },
				);
			},
		});

		return this.server.port ?? Number(this.config.port);
	}

	stop(): void {
		this.server?.stop();
		this.server = null;
	}
}
