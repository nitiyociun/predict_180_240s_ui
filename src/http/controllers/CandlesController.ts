import type {
	ILogRepository,
	IOrderRepository,
	ISignalRepository,
} from "../../infrastructure/db/interfaces";
import type { AppLogger } from "../../infrastructure/logging/AppLogger";

const MINUTE_MS = 60_000;
const WINDOW_MS = 5 * MINUTE_MS;
const BINANCE_KLINES_URL = "https://api.binance.com/api/v3/klines";

type BinanceKline = [
	openTime: number,
	open: string,
	high: string,
	low: string,
	close: string,
	volume: string,
	closeTime: number,
	...unknown[],
];

type Candle = {
	openTime: number;
	open: number;
	high: number;
	low: number;
	close: number;
	volume: number;
	closeTime: number;
};

function parseCandle(row: BinanceKline): Candle {
	return {
		openTime: Number(row[0]),
		open: Number(row[1]),
		high: Number(row[2]),
		low: Number(row[3]),
		close: Number(row[4]),
		volume: Number(row[5]),
		closeTime: Number(row[6]),
	};
}

async function fetchKlines(
	interval: "1m" | "5m",
	start: number,
	end: number,
	limit: number,
): Promise<Candle[]> {
	const query = new URLSearchParams({
		symbol: "BTCUSDT",
		interval,
		startTime: String(start),
		endTime: String(end - 1),
		limit: String(limit),
	});
	const response = await fetch(`${BINANCE_KLINES_URL}?${query}`, {
		signal: AbortSignal.timeout(8_000),
	});
	if (!response.ok) throw new Error(`Binance returned HTTP ${response.status}`);
	const rows = (await response.json()) as BinanceKline[];
	return rows.map(parseCandle);
}

export class CandlesController {
	constructor(
		private readonly orderRepo: IOrderRepository,
		private readonly signalRepo: ISignalRepository,
		private readonly logRepo: ILogRepository,
		private readonly logger: AppLogger,
	) {}

	async handle(url: URL): Promise<Response> {
		const rawStart = url.searchParams.get("window_start");
		const now = Date.now();
		const windowStart =
			rawStart === null
				? Math.floor(now / WINDOW_MS) * WINDOW_MS
				: Number(rawStart);

		if (
			!Number.isSafeInteger(windowStart) ||
			windowStart <= 0 ||
			windowStart % WINDOW_MS !== 0 ||
			windowStart > now
		) {
			return Response.json(
				{
					success: false,
					error:
						"window_start must be a past or current 5-minute UTC Unix timestamp in milliseconds.",
				},
				{ status: 400 },
			);
		}

		const windowEnd = windowStart + WINDOW_MS;
		try {
			const [oneMinute, fiveMinute] = await Promise.all([
				fetchKlines("1m", windowStart, windowEnd, 5),
				fetchKlines("5m", windowStart, windowEnd, 1),
			]);
			return Response.json({
				symbol: "BTCUSDT",
				windowStart,
				windowEnd,
				candles1m: oneMinute.filter((candle) => candle.openTime < windowEnd),
				candle5m:
					fiveMinute.find((candle) => candle.openTime === windowStart) ?? null,
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.logger.warn("CANDLES", "Binance kline request failed", {
				window_start: windowStart,
				error: message,
			});
			return Response.json(
				{ success: false, error: "Could not load Binance candle data." },
				{ status: 502 },
			);
		}
	}

	async handleContext(url: URL): Promise<Response> {
		const windowStart = Number(url.searchParams.get("window_start"));
		if (
			!Number.isSafeInteger(windowStart) ||
			windowStart <= 0 ||
			windowStart % WINDOW_MS !== 0 ||
			windowStart > Date.now()
		) {
			return Response.json(
				{ success: false, error: "Invalid 5-minute window_start timestamp." },
				{ status: 400 },
			);
		}

		try {
			const [orders, signals, logs] = await Promise.all([
				this.orderRepo.getOrdersForCandle(windowStart),
				this.signalRepo.getSignalsForCandle(windowStart),
				this.logRepo.getLogsForCandle(windowStart),
			]);
			return Response.json({
				success: true,
				windowStart,
				orders,
				signals,
				logs,
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.logger.warn("CANDLES", "Failed to load window database records", {
				window_start: windowStart,
				error: message,
			});
			return Response.json(
				{
					success: false,
					error: "Could not load database records for this window.",
				},
				{ status: 500 },
			);
		}
	}
}
