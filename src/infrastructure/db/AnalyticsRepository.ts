import type {
	CalibrationRow,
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

	async getDailySummary(dryRun: boolean): Promise<DailySummaryRow[]> {
		const dryRunInt = dryRun ? 1 : 0;
		const rows = await this.db.sql<
			{
				date: string;
				trades: string;
				wins: string;
				losses: string;
				total_pnl: number;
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
			total_pnl: Number(r.total_pnl),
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
