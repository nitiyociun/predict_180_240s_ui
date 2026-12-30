import type {
	CalibrationRow,
	DailyStopRow,
	DailySummaryRow,
	DirectionalPerfRow,
	EdgeBucketRow,
	EntryPriceBucketRow,
	HourlyPerfRow,
} from "../../domain/types";
import type { IDatabasePool } from "./DatabaseClient";
import type { IAnalyticsRepository } from "./interfaces";

export class AnalyticsRepository implements IAnalyticsRepository {
	constructor(private readonly db: IDatabasePool) {}

	async getCalibration(
		dryRun: boolean,
		sinceMs = 0,
	): Promise<CalibrationRow[]> {
		const dryRunInt = dryRun ? 1 : 0;
		type RawRow = {
			bucket: string;
			trades: string;
			wins: string;
			win_rate: string;
			avg_entry: number | null;
			mean_confidence: number;
			brier_score: number;
			net_pnl: number;
		};
		const coerce = (rows: RawRow[]): CalibrationRow[] =>
			rows.map((r) => ({
				bucket: Number(r.bucket),
				trades: Number(r.trades),
				wins: Number(r.wins),
				win_rate: Number(r.win_rate),
				avg_entry: r.avg_entry == null ? null : Number(r.avg_entry),
				mean_confidence: Number(r.mean_confidence),
				brier_score: Number(r.brier_score),
				net_pnl: Number(r.net_pnl),
			}));

		if (sinceMs === 0) {
			return coerce(
				await this.db.sql<RawRow[]>`
        SELECT
          FLOOR(confidence * 20) / 20.0                           AS bucket,
          COUNT(*)                                                           AS trades,
          SUM(CASE WHEN result_status = 'WIN' THEN 1 ELSE 0 END)            AS wins,
          SUM(CASE WHEN result_status = 'WIN' THEN 1 ELSE 0 END)::numeric
            / COUNT(*)                                                       AS win_rate,
          AVG(entry_price_per_share::float / 1e18)                          AS avg_entry,
          AVG(confidence)                                                 AS mean_confidence,
          AVG(POWER(confidence - CASE WHEN result_status = 'WIN' THEN 1 ELSE 0 END, 2)) AS brier_score,
          SUM(net_pnl_usdt::float)                                          AS net_pnl
        FROM orders
        WHERE dry_run = ${dryRunInt} AND result_status IN ('WIN','LOSS')
        GROUP BY bucket
        ORDER BY bucket
      `,
			);
		}
		return coerce(
			await this.db.sql<RawRow[]>`
      SELECT
        FLOOR(confidence * 20) / 20.0                           AS bucket,
        COUNT(*)                                                           AS trades,
        SUM(CASE WHEN result_status = 'WIN' THEN 1 ELSE 0 END)            AS wins,
        SUM(CASE WHEN result_status = 'WIN' THEN 1 ELSE 0 END)::numeric
          / COUNT(*)                                                       AS win_rate,
        AVG(entry_price_per_share::float / 1e18)                          AS avg_entry,
          AVG(confidence)                                                 AS mean_confidence,
          AVG(POWER(confidence - CASE WHEN result_status = 'WIN' THEN 1 ELSE 0 END, 2)) AS brier_score,
        SUM(net_pnl_usdt::float)                                          AS net_pnl
      FROM orders
      WHERE dry_run = ${dryRunInt} AND result_status IN ('WIN','LOSS')
        AND candle_open_ts >= ${sinceMs}
      GROUP BY bucket
      ORDER BY bucket
    `,
		);
	}

	async getDirectionalPerformance(
		dryRun: boolean,
	): Promise<DirectionalPerfRow[]> {
		const dryRunInt = dryRun ? 1 : 0;
		const rows = await this.db.sql<
			{
				direction: string;
				signals: string;
				won: string;
				lost: string;
				pnl: number;
			}[]
		>`
      SELECT
        direction,
        COUNT(*) AS signals,
        SUM(CASE WHEN result_status = 'WIN'  THEN 1 ELSE 0 END) AS won,
        SUM(CASE WHEN result_status = 'LOSS' THEN 1 ELSE 0 END) AS lost,
        SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH','EXITED')
                 THEN net_pnl_usdt::float ELSE NULL END)         AS pnl
      FROM orders
      WHERE dry_run = ${dryRunInt}
        AND result_status IN ('WIN','LOSS','PUSH','EXITED')
      GROUP BY direction
      ORDER BY direction
    `;
		return rows.map((r) => ({
			direction: r.direction,
			signals: Number(r.signals),
			won: Number(r.won),
			lost: Number(r.lost),
			pnl: Number(r.pnl),
		}));
	}

	async getDailyStops(
		dryRun: boolean,
		amount: number,
		multiplier: number,
	): Promise<DailyStopRow[]> {
		const limit = amount * multiplier;
		const rows = await this.db.sql<
			{
				date: string;
				stop_at_trade: number | null;
				stop_time_utc: string | null;
				stop_reason: "PROFIT" | "LOSS" | null;
				peak_pnl: number;
				lowest_pnl: number;
				end_pnl: number;
				total_trades: number;
				pnl_if_stopped: number;
			}[]
		>`
      WITH settled AS (
        SELECT id, COALESCE(NULLIF(resolved_at, '')::timestamptz, created_at::timestamptz) AS settled_at,
               net_pnl_usdt::float AS pnl
        FROM orders
        WHERE dry_run = ${dryRun ? 1 : 0}
          AND result_status IN ('WIN','LOSS','PUSH','EXITED') AND net_pnl_usdt IS NOT NULL
      ), daily_trades AS (
        SELECT *, (settled_at AT TIME ZONE 'UTC')::date AS day,
          ROW_NUMBER() OVER (PARTITION BY (settled_at AT TIME ZONE 'UTC')::date ORDER BY settled_at, id) AS trade_no,
          SUM(pnl) OVER (PARTITION BY (settled_at AT TIME ZONE 'UTC')::date ORDER BY settled_at, id ROWS UNBOUNDED PRECEDING) AS running_pnl
        FROM settled
      ), days AS (
        SELECT day, COUNT(*) AS total_trades, GREATEST(0, MAX(running_pnl)) AS peak_pnl,
               LEAST(0, MIN(running_pnl)) AS lowest_pnl, SUM(pnl) AS end_pnl,
               MIN(trade_no) FILTER (WHERE running_pnl >= ${limit} OR running_pnl <= ${-limit}) AS stop_at_trade
        FROM daily_trades GROUP BY day
      )
      SELECT to_char(d.day, 'YYYY-MM-DD') AS date, d.stop_at_trade,
             to_char(s.settled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS stop_time_utc,
             CASE WHEN s.running_pnl >= ${limit} THEN 'PROFIT'
                  WHEN s.running_pnl <= ${-limit} THEN 'LOSS' ELSE NULL END AS stop_reason,
             d.peak_pnl, d.lowest_pnl, d.end_pnl, d.total_trades,
             COALESCE(s.running_pnl, d.end_pnl) AS pnl_if_stopped
      FROM days d LEFT JOIN daily_trades s ON s.day = d.day AND s.trade_no = d.stop_at_trade
      ORDER BY d.day DESC
    `;
		return rows.map((r) => ({
			date: r.date,
			stop_at_trade: r.stop_at_trade == null ? null : Number(r.stop_at_trade),
			stop_time_utc: r.stop_time_utc,
			stop_reason: r.stop_reason,
			peak_pnl: Number(r.peak_pnl),
			lowest_pnl: Number(r.lowest_pnl),
			end_pnl: Number(r.end_pnl),
			total_trades: Number(r.total_trades),
			pnl_if_stopped: Number(r.pnl_if_stopped),
		}));
	}

	async getDailySummary(dryRun: boolean): Promise<DailySummaryRow[]> {
		const dryRunInt = dryRun ? 1 : 0;
		const rows = await this.db.sql<
			{
				date: string;
				trades: string;
				wins: string;
				losses: string;
				total_pnl: number;
				gross_win: number;
				gross_loss: number;
				profit_factor: number | null;
				filled_usdt: number;
				roi: number;
			}[]
		>`
      SELECT
        created_at::date AS date,
        COUNT(*) AS trades,
        SUM(CASE WHEN result_status = 'WIN'  THEN 1 ELSE 0 END) AS wins,
        SUM(CASE WHEN result_status = 'LOSS' THEN 1 ELSE 0 END) AS losses,
        SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH','EXITED')
                 THEN net_pnl_usdt::float      ELSE NULL END) AS total_pnl,
        COALESCE(SUM(GREATEST(net_pnl_usdt::float, 0)) FILTER
          (WHERE result_status IN ('WIN','LOSS','PUSH','EXITED') AND net_pnl_usdt IS NOT NULL), 0) AS gross_win,
        COALESCE(SUM(GREATEST(-net_pnl_usdt::float, 0)) FILTER
          (WHERE result_status IN ('WIN','LOSS','PUSH','EXITED') AND net_pnl_usdt IS NOT NULL), 0) AS gross_loss,
        SUM(GREATEST(net_pnl_usdt::float, 0)) FILTER
          (WHERE result_status IN ('WIN','LOSS','PUSH','EXITED') AND net_pnl_usdt IS NOT NULL) /
        NULLIF(SUM(GREATEST(-net_pnl_usdt::float, 0)) FILTER
          (WHERE result_status IN ('WIN','LOSS','PUSH','EXITED') AND net_pnl_usdt IS NOT NULL), 0) AS profit_factor,
        SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH','EXITED')
                 THEN order_amount_usdt::float ELSE NULL END) AS filled_usdt,
        CASE
          WHEN SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH','EXITED')
                        THEN order_amount_usdt::float ELSE NULL END) > 0
          THEN SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH','EXITED')
                        THEN net_pnl_usdt::float ELSE NULL END) /
               SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH','EXITED')
                        THEN order_amount_usdt::float ELSE NULL END) * 100
          ELSE NULL
        END AS roi
      FROM orders
      WHERE dry_run = ${dryRunInt}
      GROUP BY created_at::date
      ORDER BY date DESC
    `;
		return rows.map((r) => ({
			date: r.date,
			trades: Number(r.trades),
			wins: Number(r.wins),
			losses: Number(r.losses),
			total_pnl: r.total_pnl == null ? null : Number(r.total_pnl),
			gross_win: Number(r.gross_win),
			gross_loss: Number(r.gross_loss),
			profit_factor: r.profit_factor == null ? null : Number(r.profit_factor),
			filled_usdt: Number(r.filled_usdt),
			roi: Number(r.roi),
		}));
	}

	async getTotalSettledCount(dryRun: boolean): Promise<number> {
		const dryRunInt = dryRun ? 1 : 0;
		const rows = await this.db.sql<
			{ c: string }[]
		>`SELECT COUNT(*) AS c FROM orders WHERE dry_run = ${dryRunInt} AND result_status IN ('WIN','LOSS','PUSH','EXITED')`;
		return Number(rows[0]?.c ?? 0);
	}

	async getHourlyPerformance(
		dryRun: boolean,
		sinceMs = 0,
	): Promise<HourlyPerfRow[]> {
		const MIN_TRADES_FOR_SIG = 20;
		const PERMUTATIONS = 2_000;
		const dryRunInt = dryRun ? 1 : 0;

		const rows = await this.db.sql<
			{
				hour: number;
				trades: number;
				wins: number;
				losses: number;
				net_pnl: number;
			}[]
		>`
      SELECT
        EXTRACT(HOUR FROM created_at::timestamptz)::INTEGER AS hour,
        COUNT(*)                                            AS trades,
        SUM(CASE WHEN result_status = 'WIN'  THEN 1 ELSE 0 END) AS wins,
        SUM(CASE WHEN result_status = 'LOSS' THEN 1 ELSE 0 END) AS losses,
        SUM(net_pnl_usdt::float)                                 AS net_pnl
      FROM orders
      WHERE dry_run = ${dryRunInt}
        AND result_status IN ('WIN','LOSS','PUSH','EXITED')
        AND candle_open_ts >= ${sinceMs}
      GROUP BY hour
      ORDER BY hour
    `;

		if (rows.length === 0) return [];

		const poolRows = await this.db.sql<{ outcome: number }[]>`
      SELECT CASE WHEN result_status = 'WIN' THEN 1 ELSE 0 END AS outcome
      FROM orders
      WHERE dry_run = ${dryRunInt}
        AND result_status IN ('WIN','LOSS')
        AND candle_open_ts >= ${sinceMs}
    `;
		const pool = poolRows.map((r) => r.outcome);
		const totalWinLoss = pool.length;

		return rows.map((r) => {
			const trades = Number(r.trades);
			const wins = Number(r.wins);
			const losses = Number(r.losses);
			const winLoss = wins + losses;
			const win_rate = winLoss > 0 ? wins / winLoss : null;

			let p_value: number | null = null;

			if (
				win_rate !== null &&
				trades >= MIN_TRADES_FOR_SIG &&
				totalWinLoss >= trades
			) {
				let extreme = 0;
				const arr: number[] = pool.slice();
				for (let p = 0; p < PERMUTATIONS; p++) {
					for (let i = 0; i < winLoss; i++) {
						const j = i + Math.floor(Math.random() * (totalWinLoss - i));
						const tmp = arr[i] as number;
						arr[i] = arr[j] as number;
						arr[j] = tmp;
					}
					let shuffledWins = 0;
					for (let i = 0; i < winLoss; i++) shuffledWins += arr[i] as number;
					if (shuffledWins / winLoss >= win_rate) extreme++;
				}
				p_value = extreme / PERMUTATIONS;
			}

			return {
				hour: Number(r.hour),
				trades,
				wins,
				losses,
				win_rate,
				net_pnl: Number(r.net_pnl) ?? 0,
				p_value,
			};
		});
	}

	async getEntryPriceBreakdown(
		dryRun: boolean,
	): Promise<EntryPriceBucketRow[]> {
		const dryRunInt = dryRun ? 1 : 0;
		const rows = await this.db.sql<
			{ entry: string; trades: string; wins: string; net_pnl: number }[]
		>`
      SELECT
        ROUND((entry_price_per_share::numeric / 1e18)::numeric, 2) AS entry,
        COUNT(*)                                                    AS trades,
        SUM(CASE WHEN result_status = 'WIN' THEN 1 ELSE 0 END)     AS wins,
        SUM(net_pnl_usdt::numeric)                                  AS net_pnl
      FROM orders
      WHERE dry_run = ${dryRunInt}
        AND result_status IN ('WIN', 'LOSS')
        AND entry_price_per_share IS NOT NULL
      GROUP BY 1
      ORDER BY 1
    `;
		return rows.map((r) => ({
			entry: Number(r.entry),
			trades: Number(r.trades),
			wins: Number(r.wins),
			net_pnl: Number(r.net_pnl),
		}));
	}

	async getEdgeBreakdown(dryRun: boolean): Promise<EdgeBucketRow[]> {
		const dryRunInt = dryRun ? 1 : 0;
		const rows = await this.db.sql<
			{ edge_bucket: string; trades: string; wins: string; net_pnl: number }[]
		>`
      SELECT
        CASE
          WHEN expected_return < 0.02 THEN '<2%'
          WHEN expected_return < 0.05 THEN '2–5%'
          WHEN expected_return < 0.10 THEN '5–10%'
          ELSE '>=10%'
        END                                                        AS edge_bucket,
        COUNT(*)                                                   AS trades,
        SUM(CASE WHEN result_status = 'WIN' THEN 1 ELSE 0 END)    AS wins,
        SUM(net_pnl_usdt::numeric)                                 AS net_pnl
      FROM orders
      WHERE dry_run = ${dryRunInt}
        AND result_status IN ('WIN', 'LOSS')
        AND expected_return IS NOT NULL
      GROUP BY 1
      ORDER BY 1
    `;
		return rows.map((r) => ({
			edge_bucket: r.edge_bucket,
			trades: Number(r.trades),
			wins: Number(r.wins),
			net_pnl: Number(r.net_pnl),
		}));
	}
}
