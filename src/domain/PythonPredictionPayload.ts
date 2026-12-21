import type {
	DecisionResearchPrediction,
	PythonPredictionPayload,
} from "./types";

function parseDecisionResearch(
	value: unknown,
): DecisionResearchPrediction | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const d = value as Record<string, unknown>;
	const probability = (v: unknown): v is number =>
		typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
	if (
		!probability(d.probability_up) ||
		!probability(d.reversal_probability) ||
		!probability(d.threshold) ||
		d.threshold < 0.5 ||
		(d.current_direction !== "UP" && d.current_direction !== "DOWN") ||
		d.shadow_only !== true
	)
		return null;
	return {
		probability_up: d.probability_up,
		reversal_probability: d.reversal_probability,
		current_direction: d.current_direction,
		threshold: d.threshold,
		shadow_only: true,
	};
}

export function parsePythonPrediction(value: unknown): PythonPredictionPayload {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("payload must be a JSON object");
	}
	const payload = value as Record<string, unknown>;
	if (payload.event !== "live_prediction.created") {
		throw new Error("event must be live_prediction.created");
	}
	if (
		typeof payload.timestamp_utc !== "string" ||
		!Number.isFinite(Date.parse(payload.timestamp_utc))
	) {
		throw new Error("timestamp_utc must be a valid timestamp");
	}
	if (
		!Number.isSafeInteger(payload.candle_open_ts) ||
		Number(payload.candle_open_ts) <= 0
	) {
		throw new Error("candle_open_ts must be a positive safe integer");
	}
	if (payload.snapshot_seconds !== 180 && payload.snapshot_seconds !== 240) {
		throw new Error("snapshot_seconds must be 180 or 240");
	}
	const optionalNumber = (field: string): number | null => {
		const candidate = payload[field];
		if (candidate === null) return null;
		if (typeof candidate !== "number" || !Number.isFinite(candidate)) {
			throw new Error(`${field} must be a finite number or null`);
		}
		return candidate;
	};
	for (const field of [
		"price_usdt",
		"candle_open_price",
		"ask_up",
		"ask_down",
	]) {
		if (payload[field] !== undefined) optionalNumber(field);
	}
	const map = payload.predictions_by_model;
	if (!map || typeof map !== "object" || Array.isArray(map)) {
		throw new Error("predictions_by_model must be an object");
	}
	for (const [modelKey, rawModel] of Object.entries(map)) {
		if (!rawModel || typeof rawModel !== "object" || Array.isArray(rawModel)) {
			throw new Error(`prediction for ${modelKey} must be an object`);
		}
		const model = rawModel as Record<string, unknown>;
		if (
			model.model_name !== modelKey ||
			typeof modelKey !== "string" ||
			!modelKey.trim()
		) {
			throw new Error(`prediction key ${modelKey} must match model_name`);
		}
		if (typeof model.model_type !== "string" || !model.model_type.trim()) {
			throw new Error(`prediction ${modelKey} requires model_type`);
		}
		if (!["UP", "DOWN", "NO_TRADE"].includes(String(model.predict_direction))) {
			throw new Error(`prediction ${modelKey} has invalid predict_direction`);
		}
		for (const field of [
			"probability_up",
			"probability_down",
			"confidence",
			"threshold",
		]) {
			const n = model[field];
			if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 1) {
				throw new Error(
					`prediction ${modelKey}.${field} must be between 0 and 1`,
				);
			}
		}
		for (const field of ["edge_up", "edge_down"]) {
			if (model[field] === undefined) continue;
			const n = model[field];
			if (n !== null && (typeof n !== "number" || !Number.isFinite(n))) {
				throw new Error(
					`prediction ${modelKey}.${field} must be finite or null`,
				);
			}
		}
	}
	return {
		...payload,
		decision_research: parseDecisionResearch(payload.decision_research),
	} as unknown as PythonPredictionPayload;
}
