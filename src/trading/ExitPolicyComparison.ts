import type { AppConfig } from "../config/AppConfig";
import type { Direction, MarketResolution } from "../domain/types";
import type { Signal } from "../indicators/ut-bot/BinanceUtBotStream";
import type { UtBotService } from "../indicators/ut-bot/UtBotService";
import type { IDatabasePool } from "../infrastructure/db/DatabaseClient";
import type { AppLogger } from "../infrastructure/logging/AppLogger";
import type { PredictApiClient } from "../infrastructure/predict/PredictApiClient";
import type { MarketDataService } from "../market/MarketDataService";
import {
	computeExitLevel,
	detectCandle5Reversal,
	levelHit,
} from "./ExitMonitorService";

type Policy = "current" | "confirmed";
type ExitReason = "LEVEL_HIT" | "CANDLE5_REVERSAL";
export interface Trial {
	order_id: string;
	market_id: string;
	candle_open_ts: number;
	direction: Direction;
	ends_at: string;
	cost_usdt: number;
	net_shares: number;
	candle_open_price: number | null;
	signal_price_btc: number | null;
	exit_k: number;
	initial_signal: Signal;
	started_at_ms: number;
	current_exit: ExitObservation | null;
	confirmed_exit: ExitObservation | null;
	coverage_incomplete: boolean;
	monitoring_finished: boolean;
}
export interface ExitObservation {
	at_ms: number;
	reason: ExitReason;
	confirmed: boolean | null;
	btc_price: number;
	net_proceeds: number | null;
	quote_error: string | null;
}
export type TrialEntry = Pick<
	Trial,
	| "order_id"
	| "market_id"
	| "candle_open_ts"
	| "direction"
	| "ends_at"
	| "cost_usdt"
	| "net_shares"
	| "candle_open_price"
	| "signal_price_btc"
	| "exit_k"
	| "initial_signal"
	| "started_at_ms"
>;

export function policyPnl(
	trial: Trial,
	winner: Direction,
): {
	hold: number;
	current: number | null;
	confirmed: number | null;
} {
	const hold =
		(trial.direction === winner ? trial.net_shares : 0) - trial.cost_usdt;
	const exitPnl = (exit: ExitObservation | null): number | null =>
		exit === null
			? hold
			: exit.net_proceeds === null
				? null
				: exit.net_proceeds - trial.cost_usdt;
	return {
		hold,
		current: trial.coverage_incomplete ? null : exitPnl(trial.current_exit),
		confirmed: trial.coverage_incomplete ? null : exitPnl(trial.confirmed_exit),
	};
}

export function winningDirection(
	market: MarketResolution,
	upName: string,
	downName: string,
): Direction | null {
	const winners = market.outcomes.filter((o) => o.status === "WON");
	if (winners.length !== 1) return null;
	const name = winners[0]?.name.toUpperCase();
	if (name && [upName.toUpperCase(), "UP", "YES"].includes(name)) return "UP";
	if (name && [downName.toUpperCase(), "DOWN", "NO"].includes(name))
		return "DOWN";
	return null;
}

export class ExitPolicyRepository {
	constructor(private readonly db: IDatabasePool) {}
	async summary(): Promise<{ policies: unknown[]; coverage: unknown }> {
		const rows = await this.db.sql<
			{
				policy: string;
				trials: string;
				net_pnl_usdt: number;
				mean_pnl_usdt: number;
				worst_pnl_usdt: number;
				max_drawdown_usdt: number;
				losing_trials: string;
			}[]
		>`SELECT * FROM exit_policy_comparison ORDER BY policy`;
		const coverage = await this.db.sql<
			{
				total: string;
				pending: string;
				incomplete: string;
				unpriced: string;
				paired: string;
			}[]
		>`SELECT COUNT(*) AS total,
        COUNT(*) FILTER (WHERE resolved_at IS NULL) AS pending,
        COUNT(*) FILTER (WHERE coverage_incomplete) AS incomplete,
        COUNT(*) FILTER (WHERE
          (current_exit IS NOT NULL AND current_exit->>'net_proceeds' IS NULL) OR
          (confirmed_exit IS NOT NULL AND confirmed_exit->>'net_proceeds' IS NULL)) AS unpriced,
        COUNT(*) FILTER (WHERE resolved_at IS NOT NULL AND NOT coverage_incomplete
          AND hold_pnl IS NOT NULL AND current_pnl IS NOT NULL AND confirmed_pnl IS NOT NULL) AS paired
        FROM exit_policy_trials`;
		return {
			policies: rows.map((r) => ({
				policy: r.policy,
				trials: Number(r.trials),
				net_pnl_usdt: Number(r.net_pnl_usdt),
				mean_pnl_usdt: Number(r.mean_pnl_usdt),
				worst_pnl_usdt: Number(r.worst_pnl_usdt),
				max_drawdown_usdt: Number(r.max_drawdown_usdt),
				losing_trials: Number(r.losing_trials),
			})),
			coverage: Object.fromEntries(
				Object.entries(coverage[0] ?? {}).map(([k, v]) => [k, Number(v)]),
			),
		};
	}
	async insert(t: TrialEntry, observer: string): Promise<void> {
		await this.db.sql`
      INSERT INTO exit_policy_trials (order_id, market_id, candle_open_ts, direction,
        ends_at, cost_usdt, net_shares, candle_open_price, signal_price_btc,
        exit_k, initial_signal, started_at_ms, observer_id, lease_until)
      VALUES (${t.order_id}, ${t.market_id}, ${t.candle_open_ts}, ${t.direction},
        ${t.ends_at}, ${t.cost_usdt}, ${t.net_shares}, ${t.candle_open_price},
        ${t.signal_price_btc}, ${t.exit_k}, ${t.initial_signal}, ${t.started_at_ms}, ${observer}, NOW() + INTERVAL '15 seconds')
      ON CONFLICT (order_id) DO NOTHING
    `;
	}
	async pending(): Promise<Trial[]> {
		return this.db.sql<
			Trial[]
		>`SELECT order_id, market_id, candle_open_ts::float8 AS candle_open_ts,
      direction, ends_at::text AS ends_at, cost_usdt, net_shares, candle_open_price,
      signal_price_btc, exit_k, initial_signal, started_at_ms::float8 AS started_at_ms,
      current_exit, confirmed_exit, coverage_incomplete, monitoring_finished
      FROM exit_policy_trials WHERE resolved_at IS NULL`;
	}
	async hasTrial(id: string): Promise<boolean> {
		const rows = await this.db.sql<
			{ order_id: string }[]
		>`SELECT order_id FROM exit_policy_trials WHERE order_id = ${id}`;
		return rows.length > 0;
	}
	async renew(observer: string): Promise<string[]> {
		const rows = await this.db.sql<
			{ order_id: string }[]
		>`UPDATE exit_policy_trials
      SET lease_until = NOW() + INTERVAL '15 seconds'
      WHERE observer_id = ${observer} AND lease_until > NOW()
        AND NOT monitoring_finished AND resolved_at IS NULL RETURNING order_id`;
		return rows.map((r) => r.order_id);
	}
	async claim(observer: string): Promise<Trial[]> {
		return this.db.sql<
			Trial[]
		>`UPDATE exit_policy_trials SET observer_id = ${observer},
      lease_until = NOW() + INTERVAL '15 seconds', coverage_incomplete = TRUE
      WHERE resolved_at IS NULL AND NOT monitoring_finished
        AND (lease_until IS NULL OR lease_until < NOW())
      RETURNING order_id, market_id, candle_open_ts::float8 AS candle_open_ts,
        direction, ends_at::text AS ends_at, cost_usdt, net_shares, candle_open_price,
        signal_price_btc, exit_k, initial_signal, started_at_ms::float8 AS started_at_ms,
        current_exit, confirmed_exit, coverage_incomplete, monitoring_finished`;
	}
	async incomplete(id: string): Promise<void> {
		await this.db.sql`UPDATE exit_policy_trials SET coverage_incomplete = TRUE
      WHERE order_id = ${id} AND resolved_at IS NULL`;
	}
	async finish(id: string, observer: string): Promise<void> {
		const rows = await this.db.sql<
			{ order_id: string }[]
		>`UPDATE exit_policy_trials SET monitoring_finished = TRUE
      WHERE order_id = ${id} AND resolved_at IS NULL AND observer_id = ${observer}
      AND lease_until > NOW() RETURNING order_id`;
		if (!rows.length) throw new Error("Trial lease lost");
	}
	async observe(
		id: string,
		policy: Policy,
		event: ExitObservation,
		observer: string,
	): Promise<void> {
		const data = JSON.stringify(event);
		const rows =
			policy === "current"
				? await this.db.sql<
						{ order_id: string }[]
					>`UPDATE exit_policy_trials SET current_exit = ${data}::text::jsonb
          WHERE order_id = ${id} AND current_exit IS NULL AND resolved_at IS NULL
          AND observer_id = ${observer} AND lease_until > NOW() RETURNING order_id`
				: await this.db.sql<
						{ order_id: string }[]
					>`UPDATE exit_policy_trials SET confirmed_exit = ${data}::text::jsonb
          WHERE order_id = ${id} AND confirmed_exit IS NULL AND resolved_at IS NULL
          AND observer_id = ${observer} AND lease_until > NOW() RETURNING order_id`;
		if (!rows.length)
			throw new Error("Trial lease lost or exit already recorded");
	}
	async settle(t: Trial, winner: Direction): Promise<void> {
		const p = policyPnl(t, winner);
		await this.db
			.sql`UPDATE exit_policy_trials SET settlement_direction = ${winner},
      hold_pnl = ${p.hold}, current_pnl = ${p.current}, confirmed_pnl = ${p.confirmed},
      resolved_at = NOW() WHERE order_id = ${t.order_id} AND resolved_at IS NULL
      AND current_exit IS NOT DISTINCT FROM ${t.current_exit === null ? null : JSON.stringify(t.current_exit)}::text::jsonb
      AND confirmed_exit IS NOT DISTINCT FROM ${t.confirmed_exit === null ? null : JSON.stringify(t.confirmed_exit)}::text::jsonb
      AND coverage_incomplete = ${t.coverage_incomplete}`;
	}
}

interface ActiveTrial {
	trial: Trial;
	initialSignal: Signal;
	lastObservedMs: number;
}

export class ExitPolicyComparison {
	private readonly active = new Map<string, ActiveTrial>();
	private readonly observer = crypto.randomUUID();
	private timer: ReturnType<typeof setInterval> | null = null;
	private busy = false;
	private lastSweep = 0;
	ready = false;
	constructor(
		private readonly config: AppConfig,
		private readonly repo: ExitPolicyRepository,
		private readonly ut: UtBotService,
		private readonly market: MarketDataService,
		private readonly api: PredictApiClient,
		private readonly logger: AppLogger,
	) {}
	async start(): Promise<void> {
		try {
			await this.repo.pending(); // Verify the migration exists.
			await this.recover();
			this.ready = true;
			this.timer = setInterval(() => void this.tick(), 1000);
			this.timer.unref();
			void this.tick();
		} catch (error) {
			this.ready = false;
			this.logger.error(
				"EXIT_COMPARE",
				"Comparison unavailable. Apply migration 003 before paper entries.",
				{
					error: String(error),
				},
			);
		}
	}
	async register(entry: TrialEntry): Promise<void> {
		if (!this.ready) throw new Error("Exit comparison is unavailable");
		await this.repo.insert(entry, this.observer);
		const trial: Trial = {
			...entry,
			current_exit: null,
			confirmed_exit: null,
			coverage_incomplete: false,
			monitoring_finished: false,
		};
		this.active.set(entry.order_id, {
			trial,
			initialSignal: entry.initial_signal,
			lastObservedMs: entry.started_at_ms,
		});
	}
	pauseNewTrials(): void {
		this.ready = false;
	}
	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
		this.ready = false;
	}
	private async recover(): Promise<void> {
		const claimed = await this.repo.claim(this.observer);
		for (const trial of claimed) {
			if (Date.parse(trial.ends_at) <= Date.now()) {
				await this.repo.finish(trial.order_id, this.observer);
			} else {
				this.active.set(trial.order_id, {
					trial,
					initialSignal: trial.initial_signal,
					lastObservedMs: Date.now(),
				});
			}
		}
	}
	private async markIncomplete(active: ActiveTrial): Promise<void> {
		if (!active.trial.coverage_incomplete) {
			await this.repo.incomplete(active.trial.order_id);
			active.trial.coverage_incomplete = true;
		}
	}
	private async quote(
		t: Trial,
		reason: ExitReason,
		confirmed: boolean | null,
		btc: number,
		now: number,
	): Promise<ExitObservation> {
		const event: ExitObservation = {
			at_ms: now,
			reason,
			confirmed,
			btc_price: btc,
			net_proceeds: null,
			quote_error: null,
		};
		try {
			const market = await this.market.getMarketById(t.market_id);
			if (
				market.tradingStatus !== "OPEN" ||
				Date.now() >= Date.parse(t.ends_at)
			) {
				throw new Error("Market closed before quote");
			}
			const book = await this.market.getDirectionalBook(market, t.direction);
			if (Date.now() >= Date.parse(t.ends_at))
				throw new Error("Market closed before quote");
			const fill = this.market.simulateMarketSell(
				book.bids,
				t.net_shares,
				market.feeRateBps,
			);
			event.net_proceeds = fill.netProceedsUsdt;
		} catch (error) {
			event.quote_error = String(error);
		}
		return event;
	}
	private async observe(active: ActiveTrial, now: number): Promise<void> {
		const t = active.trial;
		if (now - active.lastObservedMs > 5000) await this.markIncomplete(active);
		active.lastObservedMs = now;
		if (t.current_exit && t.confirmed_exit) return;
		const state = this.ut.getState();
		if (
			!state ||
			!state.ready ||
			!state.connected ||
			state.lastPrice === null ||
			state.lastTradeAt === null ||
			now - state.lastTradeAt > 5000
		) {
			await this.markIncomplete(active);
			return;
		}
		if (state.current === "NONE" || state.current !== active.initialSignal)
			active.initialSignal = "NONE";
		const reversal = detectCandle5Reversal({
			direction: t.direction,
			candleOpenTs: t.candle_open_ts,
			nowMs: now,
			monitorStartedAtMs: t.started_at_ms,
			state,
			initialSignalAtEntry: active.initialSignal,
		});
		const level =
			t.candle_open_price !== null && t.signal_price_btc !== null
				? computeExitLevel(
						t.direction,
						t.candle_open_price,
						t.signal_price_btc,
						t.exit_k,
					)
				: null;
		const reasons: Array<[Policy, ExitReason, boolean | null]> = [];
		if (!t.current_exit) {
			if (reversal)
				reasons.push(["current", "CANDLE5_REVERSAL", reversal.confirmed]);
			else if (level !== null && levelHit(t.direction, level, state.lastPrice))
				reasons.push(["current", "LEVEL_HIT", null]);
		}
		if (!t.confirmed_exit && reversal?.confirmed)
			reasons.push(["confirmed", "CANDLE5_REVERSAL", true]);
		// A shared trigger uses one quote for both policies.
		let quote: ExitObservation | null = null;
		for (const [policy, reason, confirmed] of reasons) {
			if (!quote || quote.reason !== reason)
				quote = await this.quote(t, reason, confirmed, state.lastPrice, now);
			await this.repo.observe(t.order_id, policy, quote, this.observer);
			if (policy === "current") t.current_exit = quote;
			else t.confirmed_exit = quote;
		}
	}
	private async tick(): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		try {
			const now = Date.now();
			const owned = new Set(await this.repo.renew(this.observer));
			for (const id of this.active.keys())
				if (!owned.has(id)) this.active.delete(id);
			await this.recover();
			for (const [id, active] of this.active) {
				if (now >= Date.parse(active.trial.ends_at)) {
					if (now - active.lastObservedMs > 5000)
						await this.markIncomplete(active);
					await this.repo.finish(id, this.observer);
					active.trial.monitoring_finished = true;
					this.active.delete(id);
					continue;
				}
				try {
					await this.observe(active, now);
				} catch (error) {
					await this.markIncomplete(active);
					this.logger.error("EXIT_COMPARE", "Observation failed", {
						orderId: id,
						error: String(error),
					});
				}
			}
			if (now - this.lastSweep >= 30_000) {
				this.lastSweep = now;
				const pending = await this.repo.pending();
				for (const t of pending) {
					if (!t.monitoring_finished || now < Date.parse(t.ends_at) + 15_000)
						continue;
					try {
						const { data } = await this.api.authedGet<MarketResolution>(
							`/markets/${t.market_id}`,
						);
						if (data.status !== "RESOLVED") continue;
						const winner = winningDirection(
							data,
							this.config.upOutcomeName,
							this.config.downOutcomeName,
						);
						if (!winner) {
							this.logger.warn(
								"EXIT_COMPARE",
								"Resolved market has no unique direction",
								{ orderId: t.order_id },
							);
							continue;
						}
						await this.repo.settle(t, winner);
					} catch (error) {
						this.logger.warn(
							"EXIT_COMPARE",
							"Settlement lookup failed; will retry",
							{ orderId: t.order_id, error: String(error) },
						);
					}
				}
			}
		} catch (error) {
			this.logger.error("EXIT_COMPARE", "Comparison tick failed", {
				error: String(error),
			});
		} finally {
			this.busy = false;
		}
	}
}
