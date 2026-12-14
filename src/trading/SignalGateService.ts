import type { AppConfig } from "../config/AppConfig";
import {
	type Direction,
	type LivePredictionPayload,
	type SnapshotSeconds,
	VALID_SNAPSHOTS,
} from "../domain/types";
import type { UtBotService } from "../indicators/ut-bot/UtBotService";
import type { AppLogger } from "../infrastructure/logging/AppLogger";

export interface GateRejection {
	status: number;
	error: string;
}

export class SignalGateService {
	constructor(
		private readonly config: AppConfig,
		private readonly utBot: UtBotService,
		private readonly logger: AppLogger,
	) {}

	validatePayload(
		body: LivePredictionPayload,
		ip: string,
	): GateRejection | null {
		const { predict_direction, confidence, candle_open_ts, snapshot_seconds } =
			body;

		if (!VALID_SNAPSHOTS.includes(snapshot_seconds as SnapshotSeconds)) {
			return {
				status: 422,
				error: `Invalid snapshot_seconds: ${snapshot_seconds}. Accepted: 180, 240.`,
			};
		}

		if (predict_direction !== "UP" && predict_direction !== "DOWN") {
			return {
				status: 422,
				error: "Invalid predict_direction. Expected UP or DOWN.",
			};
		}

		if (
			snapshot_seconds === 180 &&
			confidence <= this.config.minConfidence180s
		) {
			this.logger.log("POST /order", "Rejected — 180s confidence too low", {
				ip,
				confidence,
				required: this.config.minConfidence180s,
				snapshot_seconds,
				candle_open_ts,
			});
			return {
				status: 422,
				error: `180s snapshot requires confidence strictly above ${this.config.minConfidence180s}.`,
			};
		}

		if (confidence < this.config.confidenceThreshold) {
			this.logger.log("POST /order", "Rejected — below confidence floor", {
				ip,
				confidence,
				floor: this.config.confidenceThreshold,
				snapshot_seconds,
				candle_open_ts,
			});
			return {
				status: 422,
				error: `Confidence ${confidence} is below floor ${this.config.confidenceThreshold}.`,
			};
		}

		return null;
	}

	checkUtBotConflict(
		body: LivePredictionPayload,
		direction: Direction,
		ip: string,
	): string | null {
		const { confidence, candle_open_ts, snapshot_seconds } = body;
		const utCheck = this.utBot.check(direction);
		if (utCheck.aligned) return null;

		const activeConflict =
			utCheck.signal !== "NONE" &&
			((utCheck.signal === "SELL" && direction === "UP") ||
				(utCheck.signal === "BUY" && direction === "DOWN"));

		if (!activeConflict) {
			this.logger.log(
				"POST /order",
				"UT Bot silent — proceeding on model confidence",
				{
					ip,
					snapshot_seconds,
					candle_open_ts,
					confidence,
					direction,
					utReason: utCheck.reason,
					utSignal: utCheck.signal,
				},
			);
			return null;
		}

		const threshold = this.config.utBotConflictDistanceThreshold;
		const signalPrice = utCheck.signalPrice;
		const candleOpenPrice = body.candle_open_price;
		if (
			signalPrice !== null &&
			candleOpenPrice !== null &&
			candleOpenPrice > 0
		) {
			const distance =
				Math.abs(signalPrice - candleOpenPrice) / candleOpenPrice;
			if (distance <= threshold) {
				this.logger.log(
					"POST /order",
					"UT Bot conflict within distance threshold — proceeding",
					{
						ip,
						snapshot_seconds,
						candle_open_ts,
						direction,
						utSignal: utCheck.signal,
						signalPrice,
						candleOpenPrice,
						distancePct: (distance * 100).toFixed(4),
						thresholdPct: (threshold * 100).toFixed(2),
					},
				);
				return null;
			}
		}

		this.logger.log("POST /order", "Skipped — UT Bot active conflict", {
			ip,
			snapshot_seconds,
			candle_open_ts,
			confidence,
			direction,
			reason: utCheck.reason,
			utSignal: utCheck.signal,
			utCurrent: utCheck.state?.current ?? "N/A",
			utLastPrice: utCheck.state?.lastPrice ?? null,
			utConnected: utCheck.state?.connected ?? false,
			utReady: utCheck.state?.ready ?? false,
		});
		return utCheck.reason;
	}
}
