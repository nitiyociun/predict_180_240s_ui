import { utBot } from "./indicators/ut_bot_alert/index.ts";
import { config } from "./lib/config";
import { log } from "./lib/logger";
import { handleDashboardApi } from "./routes/api/dashboard";
import { handleHourlyPerformanceApi } from "./routes/api/hourly-performance";
import { handleLogsApi } from "./routes/api/logs";
import { handlePerformanceApi } from "./routes/api/performance";
import { handlePredictMatches } from "./routes/api/predict-matches";
import { handlePredictOrders } from "./routes/api/predict-orders";
import { handleSignalsApi } from "./routes/api/signals";
import { handleTradesApi } from "./routes/api/trades";
import { handleHome } from "./routes/home";
import { handleOrder } from "./routes/order";
import { initializeGemini } from "./services/gemini-reviewer";
import {
	resumePendingSettlements,
	startShadowSweeper,
} from "./services/settlement";

const server = Bun.serve({
	hostname: "0.0.0.0",
	port: config.port,
	async fetch(req, server) {
		const { method, url } = req;
		const parsed = new URL(url);
		const { pathname } = parsed;

		const ip = server.requestIP(req)?.address ?? "unknown";

		if (method === "GET" && pathname === "/") return handleHome();
		if (
			method === "GET" &&
			(pathname.endsWith(".css") || pathname.endsWith(".js"))
		) {
			const file = Bun.file(`public${pathname}`);
			const exists = await file.exists();
			if (exists) {
				const ext = pathname.endsWith(".css")
					? "text/css"
					: "application/javascript";
				return new Response(file, { headers: { "Content-Type": ext } });
			}
		}
		if (method === "POST" && pathname === "/order") return handleOrder(req, ip);
		if (method === "GET" && pathname === "/api/dashboard")
			return handleDashboardApi(parsed);
		if (method === "GET" && pathname === "/api/predict-orders")
			return handlePredictOrders(parsed);
		if (method === "GET" && pathname === "/api/predict-matches")
			return handlePredictMatches(parsed);
		if (method === "GET" && pathname === "/api/signals")
			return handleSignalsApi(parsed);
		if (method === "GET" && pathname === "/api/logs")
			return handleLogsApi(parsed);
		if (method === "GET" && pathname === "/api/paper-trades")
			return handleTradesApi(parsed, true);
		if (method === "GET" && pathname === "/api/live-trades")
			return handleTradesApi(parsed, false);
		if (method === "GET" && pathname === "/api/performance")
			return handlePerformanceApi(parsed);
		if (method === "GET" && pathname === "/api/hourly-performance")
			return handleHourlyPerformanceApi(parsed);

		log("404", `${method} ${pathname}`, { ip });
		return Response.json(
			{ success: false, error: "Not found" },
			{ status: 404 },
		);
	},
});

// Re-schedule paper and live trades that were still open when the server last stopped.
resumePendingSettlements();
// Settle skipped signals as shadow trades once their markets resolve.
startShadowSweeper();
utBot.start();

process.on("SIGINT", () => {
	utBot.stop();
	process.exit(0);
});
process.on("SIGTERM", () => {
	utBot.stop();
	process.exit(0);
});

log("SERVER", `Running on http://localhost:${server.port}`);
log("SERVER", `Network:              ${config.network}`);
log("SERVER", `Series:               ${config.seriesSlug}`);
log("SERVER", `Order amount min:     ${config.orderAmountMinUsdt} USDT`);
log("SERVER", `Order amount max:     ${config.orderAmountMaxUsdt} USDT`);
log("SERVER", `Confidence threshold: ${config.confidenceThreshold}`);
log("SERVER", `Auto approve:         ${config.autoApprove}`);
log("SERVER", `Dry run:              ${config.dryRun}`);
log(
	"SERVER",
	`UT Bot gate:          ${config.utBotEnabled} (key=${config.utBotKeyValue} atr=${config.utBotAtrPeriod} maxAgeMin=${config.utBotMaxAgeMin} failOpen=${config.utBotFailOpen})`,
);

await initializeGemini();
