import { createHash } from "node:crypto";
import { join } from "node:path";
import { GoogleGenAI } from "@google/genai";
import { config } from "../lib/config";
import { getGeminiUsageEvents, insertLog } from "../lib/db";
import { log } from "../lib/logger";

const MODEL = "gemini-3.5-flash-lite";
const REQUEST_TIMEOUT_MS = 10_000;
const CONFIG_PATH = join(import.meta.dir, "../../.env.gemini.json");

type GeminiKey = { id: string; key: string; dailyLimit: number };
type GeminiKeyFile = { keys: GeminiKey[] };
type UsageEvent = {
	kind?: string;
	quotaDate?: string;
	keyId?: string;
};
export type UtConflictReviewInput = {
	reviewReasons: Array<"UT_BOT_CONFLICT" | "MIN_EDGE">;
	candle_open_ts: number;
	snapshot_seconds: number;
	direction: "UP" | "DOWN";
	probability_up: number;
	confidence: number;
	threshold: number;
	model_type: string;
	price_usdt: number;
	snapshot_price_usdt: number;
	candle_open_price: number | null;
	market: {
		id: string | number;
		title: string;
		endsAt: string;
		feeRateBps: number;
	};
	entry: {
		price: number;
		expectedReturn: number;
		feeUsdt: number;
		amountUsdt: number;
	};
	orderbook: {
		bestAsk: number | null;
		bestBid: number | null;
		spread: number | null;
		askLiquidityUsdt: number;
		bidLiquidityUsdt: number;
		depthImbalance: number;
		asks: Array<[number, number]>;
		bids: Array<[number, number]>;
		updatedAt: number;
	};
	executionRules: {
		confidenceThreshold: number;
		minConfidence180s: number;
		minEdge: number;
		maxEntryPrice: number;
	};
	utBot: {
		signal: string;
		reason: string;
		signalPrice: number | null;
		current: string | null;
		lastPrice: number | null;
		connected: boolean;
		ready: boolean;
	};
};

export type UtConflictReview = {
	decision: "ALLOW" | "BLOCK" | "UNCERTAIN";
	reason: string;
	keyId: string;
	quotaDate: string;
	latencyMs: number;
};

const keyUsage = new Map<string, number>();
const blockedKeys = new Set<string>();
const reviewCache = new Map<string, Promise<UtConflictReview | null>>();
let keyFile: GeminiKeyFile | null = null;
let keyFileLoaded = false;
let usageDate = "";
let usageLoad: Promise<void> | null = null;
let reservationChain = Promise.resolve();
let cursor = 0;

function pacificQuotaDate(date = new Date()): string {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: "America/Los_Angeles",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(date);
	const part = (type: string) =>
		parts.find((item) => item.type === type)?.value ?? "";
	return `${part("year")}-${part("month")}-${part("day")}`;
}

async function loadKeyFile(): Promise<GeminiKeyFile | null> {
	if (keyFileLoaded) return keyFile;
	keyFileLoaded = true;
	try {
		const parsed = JSON.parse(
			await Bun.file(CONFIG_PATH).text(),
		) as GeminiKeyFile;
		if (!Array.isArray(parsed.keys)) throw new Error('expected a "keys" array');
		const keys: GeminiKey[] = parsed.keys
			.filter((item) => typeof item.key === "string" && item.key.trim())
			.map((item) => {
				const dailyLimit = Number(item.daily_limit);
				if (
					!Number.isInteger(dailyLimit) ||
					dailyLimit < 1 ||
					dailyLimit > 500
				) {
					throw new Error("each key requires daily_limit from 1 to 500");
				}
				const key = item.key.trim();
				return {
					id: createHash("sha256").update(key).digest("hex").slice(0, 12),
					key,
					dailyLimit,
				};
			});
		keyFile = { keys };
		log(
			"GEMINI",
			keyFile.keys.length > 0
				? `Status: ENABLED (${keyFile.keys.length} API key(s) loaded)`
				: "Status: DISABLED (no API keys configured)",
			{ configFile: ".env.gemini.json" },
		);
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		log("GEMINI", "Status: DISABLED (Gemini key file unavailable)", {
			configFile: ".env.gemini.json",
			error: message,
		});
		keyFile = null;
	}
	return keyFile;
}

export async function initializeGemini(): Promise<void> {
	await loadKeyFile();
}

async function refreshUsage(date: string): Promise<void> {
	if (usageDate === date) return;
	if (usageLoad) {
		await usageLoad;
		if (usageDate === date) return;
	}
	usageLoad = (async () => {
		const events = await getGeminiUsageEvents(date);
		keyUsage.clear();
		blockedKeys.clear();
		for (const item of events) {
			const event = item as UsageEvent;
			if (event.kind === "key_quota_blocked" && event.keyId) {
				blockedKeys.add(event.keyId);
				continue;
			}
			if (event.kind !== "request_reserved" || !event.keyId) continue;
			keyUsage.set(event.keyId, (keyUsage.get(event.keyId) ?? 0) + 1);
		}
		usageDate = date;
	})();
	try {
		await usageLoad;
	} finally {
		usageLoad = null;
	}
}

async function reserveKey(
	date: string,
	candleOpenTs: number,
): Promise<GeminiKey | null> {
	let release!: () => void;
	const previous = reservationChain;
	reservationChain = new Promise<void>((resolve) => (release = resolve));
	await previous;
	try {
		await refreshUsage(date);
		const keys = (await loadKeyFile())?.keys ?? [];
		const available = keys.filter(
			(key) =>
				!blockedKeys.has(key.id) &&
				(keyUsage.get(key.id) ?? 0) < key.dailyLimit,
		);
		if (available.length === 0) return null;
		available.sort(
			(a, b) => (keyUsage.get(a.id) ?? 0) - (keyUsage.get(b.id) ?? 0),
		);
		const firstAvailable = available[0];
		if (!firstAvailable) return null;
		const lowestCount = keyUsage.get(firstAvailable.id) ?? 0;
		const tied = available.filter(
			(key) => (keyUsage.get(key.id) ?? 0) === lowestCount,
		);
		const selected = tied[cursor++ % tied.length];
		if (!selected) return null;
		const reservation = {
			kind: "request_reserved",
			model: MODEL,
			quotaDate: date,
			keyId: selected.id,
			candle_open_ts: candleOpenTs,
		};
		await insertLog(
			new Date().toISOString(),
			"GEMINI",
			"Gemini request reserved",
			JSON.stringify(reservation),
			String(candleOpenTs),
			config.dryRun,
		);
		keyUsage.set(selected.id, (keyUsage.get(selected.id) ?? 0) + 1);
		return selected;
	} catch (err) {
		log(
			"GEMINI",
			"Could not reserve or persist quota usage; skipping AI review",
			{
				candle_open_ts: candleOpenTs,
				error: err instanceof Error ? err.message : String(err),
			},
		);
		return null;
	} finally {
		release();
	}
}

function cacheKey(input: UtConflictReviewInput): string {
	return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

async function runReview(
	input: UtConflictReviewInput,
): Promise<UtConflictReview | null> {
	const date = pacificQuotaDate();
	const reserved = await reserveKey(date, input.candle_open_ts);
	if (!reserved) {
		log("GEMINI", "No Gemini quota available; keeping trade skipped", {
			kind: "review_skipped",
			quotaDate: date,
			model: MODEL,
			candle_open_ts: input.candle_open_ts,
			snapshot_seconds: input.snapshot_seconds,
		});
		return null;
	}

	const start = performance.now();
	try {
		const ai = new GoogleGenAI({ apiKey: reserved.key });
		const response = await ai.models.generateContent({
			model: MODEL,
			contents: [
				"Review this UP/DOWN market trade candidate for the listed reviewReasons. You may recommend ALLOW only for a UT_BOT_CONFLICT or a MIN_EDGE skip, based on the supplied orderbook and execution evidence. Do not invent a new direction or probability. Return ALLOW only when the evidence clearly supports proceeding; otherwise return BLOCK or UNCERTAIN. Confidence thresholds, maximum entry price, liquidity, position limits, and all other safety rules are hard limits and cannot be overridden. A MIN_EDGE ALLOW only permits bypassing the configured minimum-edge gate; it does not waive any other check.",
				JSON.stringify(input),
			].join("\n\n"),
			config: {
				temperature: 0,
				maxOutputTokens: 120,
				responseMimeType: "application/json",
				responseSchema: {
					type: "OBJECT",
					properties: {
						decision: { type: "STRING", enum: ["ALLOW", "BLOCK", "UNCERTAIN"] },
						reason: { type: "STRING" },
					},
					required: ["decision", "reason"],
				},
				httpOptions: {
					timeout: REQUEST_TIMEOUT_MS,
					retryOptions: { attempts: 1 },
				},
			},
		});
		const parsed = JSON.parse(response.text ?? "{}") as {
			decision?: string;
			reason?: string;
		};
		const decision = parsed.decision;
		if (
			decision !== "ALLOW" &&
			decision !== "BLOCK" &&
			decision !== "UNCERTAIN"
		) {
			throw new Error("Gemini returned an invalid decision");
		}
		const result: UtConflictReview = {
			decision,
			reason: String(parsed.reason ?? "No reason provided").slice(0, 300),
			keyId: reserved.id,
			quotaDate: date,
			latencyMs: Math.round(performance.now() - start),
		};
		log("GEMINI", "Trade skip reviewed", {
			kind: "review_result",
			candle_open_ts: input.candle_open_ts,
			snapshot_seconds: input.snapshot_seconds,
			model: MODEL,
			...result,
		});
		return result;
	} catch (err) {
		const raw = err instanceof Error ? err.message : String(err);
		const status = Number((err as { status?: unknown }).status ?? 0);
		if (status === 429 || raw.includes("RESOURCE_EXHAUSTED")) {
			blockedKeys.add(reserved.id);
			try {
				await insertLog(
					new Date().toISOString(),
					"GEMINI",
					"Gemini API key quota blocked",
					JSON.stringify({
						kind: "key_quota_blocked",
						quotaDate: date,
						model: MODEL,
						keyId: reserved.id,
					}),
					String(input.candle_open_ts),
					config.dryRun,
				);
			} catch {
				// Keep the in-memory quota block even if logging is temporarily unavailable.
			}
		}
		const safeError = raw.split(reserved.key).join("[redacted]");
		log("GEMINI", "Review failed; keeping trade skipped", {
			kind: "review_error",
			candle_open_ts: input.candle_open_ts,
			snapshot_seconds: input.snapshot_seconds,
			model: MODEL,
			keyId: reserved.id,
			quotaDate: date,
			latencyMs: Math.round(performance.now() - start),
			error: safeError,
		});
		return null;
	}
}

export function reviewTradeSkip(
	input: UtConflictReviewInput,
): Promise<UtConflictReview | null> {
	const key = cacheKey(input);
	const existing = reviewCache.get(key);
	if (existing) return existing;
	const review = runReview(input);
	reviewCache.set(key, review);
	if (reviewCache.size > 2_000) {
		const oldest = reviewCache.keys().next().value;
		if (oldest) reviewCache.delete(oldest);
	}
	return review;
}
