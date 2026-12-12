import "dotenv/config";

function required(key: string): string {
	const value = process.env[key];
	if (!value) throw new Error(`Missing required env variable: ${key}`);
	return value;
}

function optional(key: string, fallback: string): string {
	return process.env[key] || fallback;
}

function num(key: string, fallback: string): number {
	const n = Number(optional(key, fallback));
	if (!Number.isFinite(n)) throw new Error(`Invalid number for ${key}`);
	return n;
}

const network = optional("NETWORK", "testnet") as "mainnet" | "testnet";

const defaultSeriesSlug =
	network === "mainnet" ? "btc-updown-5m" : "ant-updown-1h";

export const config = {
	port: optional("PORT", "3000"),

	network,
	apiKey: optional("PREDICT_API_KEY", ""),
	privateKey: required("WALLET_PRIVATE_KEY"),

	seriesSlug: optional("SERIES_SLUG", defaultSeriesSlug),
	orderAmountMinUsdt: num("ORDER_AMOUNT_MIN_USDT", "1"),
	orderAmountMaxUsdt: num("ORDER_AMOUNT_MAX_USDT", "1"),
	slippageBps: Number(optional("SLIPPAGE_BPS", "100")),
	confidenceThreshold: Number(optional("CONFIDENCE_THRESHOLD", "0.7")),
	minConfidence180s: num("MIN_CONFIDENCE_180S", "0.95"),
	autoApprove: optional("AUTO_APPROVE", "false") === "true",
	dryRun: optional("DRY_RUN", "false") === "true",
	minEdge: num("MIN_EDGE", "0"),
	maxEntryPrice: num("MAX_ENTRY_PRICE", "1"),

	upOutcomeName: optional("UP_OUTCOME_NAME", "UP").toUpperCase(),
	downOutcomeName: optional("DOWN_OUTCOME_NAME", "DOWN").toUpperCase(),

	databaseUrl: required("DATABASE_URL"),

	apiToken: required("API_TOKEN"),

	utBotEnabled: optional("UT_BOT_ENABLED", "false") === "true",
	utBotKeyValue: num("UT_BOT_KEY_VALUE", "1"),
	utBotAtrPeriod: num("UT_BOT_ATR_PERIOD", "10"),
	utBotMaxAgeMin: num("UT_BOT_MAX_AGE_MIN", "5"),
	utBotFailOpen: optional("UT_BOT_FAIL_OPEN", "false") === "true",
	utBotConflictDistanceThreshold: num(
		"UT_BOT_CONFLICT_DISTANCE_THRESHOLD",
		"0.0012",
	),
} as const;
