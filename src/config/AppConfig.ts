import "dotenv/config";

export type Network = "mainnet" | "testnet";

function required(key: string): string {
	const value = process.env[key];
	if (!value?.trim()) throw new Error(`Missing required env variable: ${key}`);
	return value.trim();
}

function optional(key: string, fallback: string): string {
	return process.env[key] || fallback;
}

function num(key: string, fallback: string): number {
	const n = Number(optional(key, fallback));
	if (!Number.isFinite(n)) throw new Error(`Invalid number for ${key}`);
	return n;
}

export class AppConfig {
	readonly port: string;
	readonly network: Network;
	readonly apiKey: string;
	readonly privateKey: string;

	readonly seriesSlug: string;
	readonly symbol: string;
	readonly interval: string;

	readonly orderAmountMinUsdt: number;
	readonly orderAmountMaxUsdt: number;
	readonly slippageBps: number;
	readonly confidenceThreshold: number;
	readonly minConfidence180s: number;
	readonly autoApprove: boolean;
	readonly dryRun: boolean;
	readonly liveEntriesPaused: boolean;
	readonly minEdge: number;
	readonly maxEntryPrice: number;

	readonly upOutcomeName: string;
	readonly downOutcomeName: string;

	readonly databaseUrl: string;
	readonly dbPoolMax: number;
	readonly dbPoolMin: number;
	readonly dbIdleTimeoutSec: number;
	readonly dbConnectTimeoutSec: number;
	readonly dbQueueTimeoutSec: number;
	readonly dbQueryTimeoutSec: number;
	readonly dbMaxLifetimeSec: number;
	readonly apiToken: string;
	readonly pythonProjectPath: string;
	readonly pythonExecutable: string;
	readonly livePredictionsModelAllowlist: ReadonlySet<string>;

	readonly utBotEnabled: boolean;
	readonly utBotKeyValue: number;
	readonly utBotAtrPeriod: number;
	readonly utBotMaxAgeMin: number;
	readonly utBotFailOpen: boolean;
	readonly utBotConflictDistanceThreshold: number;

	readonly decisionShadowEnabled: boolean;
	readonly decisionMinConfidence: number;
	readonly decisionMaxLossUsdt: number;
	readonly exitEnabled: boolean;
	readonly exitCandle5ReversalEnabled: boolean;
	readonly exitK: number;

	get executionDisabledReason(): string | null {
		if (!this.privateKey) {
			return "WALLET_PRIVATE_KEY is not configured; order execution is disabled.";
		}
		if (this.network === "mainnet" && !this.apiKey) {
			return "PREDICT_API_KEY is not configured; mainnet order execution is disabled.";
		}
		return null;
	}

	private constructor() {
		this.port = optional("PORT", "3000");
		this.network = optional("NETWORK", "testnet") as Network;
		this.apiKey = optional("PREDICT_API_KEY", "").trim();
		this.privateKey = optional("WALLET_PRIVATE_KEY", "").trim();

		const defaultSeriesSlug =
			this.network === "mainnet" ? "btc-updown-5m" : "ant-updown-1h";
		this.seriesSlug = optional("SERIES_SLUG", defaultSeriesSlug);

		const parts = this.seriesSlug.split("-");
		this.symbol = (parts[0] || "BTC").toUpperCase();
		this.interval = parts[parts.length - 1] || "5m";

		this.orderAmountMinUsdt = num("ORDER_AMOUNT_MIN_USDT", "1");
		this.orderAmountMaxUsdt = num("ORDER_AMOUNT_MAX_USDT", "1");
		this.slippageBps = Number(optional("SLIPPAGE_BPS", "100"));
		this.confidenceThreshold = Number(optional("CONFIDENCE_THRESHOLD", "0.7"));
		this.minConfidence180s = num("MIN_CONFIDENCE_180S", "0.95");
		this.autoApprove = optional("AUTO_APPROVE", "false") === "true";
		this.dryRun = optional("DRY_RUN", "false") === "true";
		this.liveEntriesPaused =
			optional("LIVE_ENTRIES_PAUSED", "true") !== "false";
		this.minEdge = num("MIN_EDGE", "0");
		this.maxEntryPrice = num("MAX_ENTRY_PRICE", "1");

		this.upOutcomeName = optional("UP_OUTCOME_NAME", "UP").toUpperCase();
		this.downOutcomeName = optional("DOWN_OUTCOME_NAME", "DOWN").toUpperCase();

		this.databaseUrl = required("DATABASE_URL");
		this.dbPoolMax = num("DB_POOL_MAX", "10");
		this.dbPoolMin = num("DB_POOL_MIN", "0");
		this.dbIdleTimeoutSec = num("DB_IDLE_TIMEOUT_SEC", "120");
		this.dbConnectTimeoutSec = num("DB_CONNECT_TIMEOUT_SEC", "10");
		this.dbQueueTimeoutSec = num("DB_QUEUE_TIMEOUT_SEC", "10");
		this.dbQueryTimeoutSec = num("DB_QUERY_TIMEOUT_SEC", "30");
		this.dbMaxLifetimeSec = num("DB_MAX_LIFETIME_SEC", "1800");
		this.apiToken = optional("API_TOKEN", "").trim();
		this.pythonProjectPath = optional("PYTHON_PROJECT_PATH", "").trim();
		this.pythonExecutable = optional("PYTHON_EXECUTABLE", "").trim();
		this.livePredictionsModelAllowlist = new Set(
			optional("LIVE_PREDICTIONS_MODEL_ALLOWLIST", "")
				.split(",")
				.map((name) => name.trim())
				.filter(Boolean),
		);

		this.utBotEnabled = optional("UT_BOT_ENABLED", "false") === "true";
		this.utBotKeyValue = num("UT_BOT_KEY_VALUE", "1");
		this.utBotAtrPeriod = num("UT_BOT_ATR_PERIOD", "10");
		this.utBotMaxAgeMin = num("UT_BOT_MAX_AGE_MIN", "5");
		this.utBotFailOpen = optional("UT_BOT_FAIL_OPEN", "false") === "true";
		this.utBotConflictDistanceThreshold = num(
			"UT_BOT_CONFLICT_DISTANCE_THRESHOLD",
			"0.0006",
		);

		this.decisionShadowEnabled =
			optional("DECISION_SHADOW_ENABLED", "true") === "true";
		this.decisionMinConfidence = num("DECISION_MIN_CONFIDENCE", "0.8");
		this.decisionMaxLossUsdt = num("DECISION_MAX_LOSS_USDT", "1");
		this.exitEnabled = optional("EXIT_ENABLED", "false") === "true";
		this.exitCandle5ReversalEnabled =
			optional("EXIT_CANDLE5_REVERSAL_ENABLED", "false") === "true";
		this.exitK = num("EXIT_K", "0.5");
	}

	static load(): AppConfig {
		return new AppConfig();
	}
}
