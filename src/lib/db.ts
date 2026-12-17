import postgres from "postgres";
import type {
	ActualFill,
	CalibrationRow,
	DailySummaryRow,
	DashboardOverview,
	DbLog,
	DbOrder,
	DbSignal,
	DirectionalPerfRow,
	HourlyPerfRow,
	OrderRecord,
	PaperTradeStats,
	PendingSettlement,
	PendingShadow,
	ShadowStatRow,
	SignalRecord,
	SignalStats,
} from "../types/order";
import { config } from "./config";

export const sql = postgres(config.databaseUrl);

const SIGNAL_COLS: string[] = [
	"candle_open_ts",
	"snapshot_seconds",
	"direction",
	"probability_up",
	"confidence",
	"model_type",
	"price_usdt",
	"snapshot_price_usdt",
	"candle_open_price",
	"outcome",
	"reason",
	"order_row_id",
	"dry_run",
	"market_id",
	"market_ends_at",
	"amount_usdt",
	"entry_price",
	"net_shares",
	"fee_usdt",
	"expected_return",
];

const LOG_KEEP_ROWS = 50_000;

export async function insertLog(
	ts: string,
	tag: string,
	message: string,
	data: string | null,
	ref: string | null = null,
	dryRun: boolean | null = null,
): Promise<void> {
	const dryRunInt = dryRun === true ? 1 : dryRun === false ? 0 : null;
	await sql`INSERT INTO logs (ts, tag, message, data, ref, dry_run) VALUES (${ts}, ${tag}, ${message}, ${data}, ${ref}, ${dryRunInt})`;
}

export async function pruneLogs(): Promise<void> {
	await sql`DELETE FROM logs
		WHERE id <= (SELECT MAX(id) FROM logs) - ${LOG_KEEP_ROWS}
		AND tag <> 'GEMINI'`;
}

/** Reads Gemini request reservations from the existing logs.data column. */
export async function getGeminiUsageEvents(
	quotaDate: string,
): Promise<Array<Record<string, unknown>>> {
	const pattern = `%"quotaDate":"${quotaDate}"%`;
	const rows = await sql<{ data: string | null }[]>`
		SELECT data FROM logs
		WHERE tag = 'GEMINI' AND data LIKE ${pattern}
		ORDER BY id
	`;
	const events: Array<Record<string, unknown>> = [];
	for (const row of rows) {
		if (!row.data) continue;
		try {
			const parsed = JSON.parse(row.data) as Record<string, unknown>;
			if (parsed.quotaDate === quotaDate) events.push(parsed);
		} catch {
			// Ignore non-JSON legacy log rows.
		}
	}
	return events;
}

export async function getLogTags(): Promise<string[]> {
	const rows = await sql<
		{ tag: string }[]
	>`SELECT DISTINCT tag FROM logs ORDER BY tag`;
	return rows.map((r) => r.tag);
}

export async function getLogs(
	limit: number,
	offset: number,
	tag?: string,
	search?: string,
	ref?: string,
	dryRun?: boolean | null,
): Promise<{ rows: DbLog[]; total: number }> {
	const where: string[] = [];
	const params: (string | number)[] = [];
	let i = 1;
	if (ref) {
		where.push(`ref = $${i++}`);
		params.push(ref);
	}
	if (tag) {
		where.push(`tag = $${i++}`);
		params.push(tag);
	}
	if (search) {
		where.push(`(message LIKE $${i++} OR data LIKE $${i++})`);
		params.push(`%${search}%`, `%${search}%`);
	}
	if (dryRun === true) where.push("dry_run = 1");
	if (dryRun === false) where.push("dry_run = 0");

	const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

	const countQuery = `SELECT COUNT(*) as c FROM logs ${clause}`;
	const rowQuery = `SELECT * FROM logs ${clause} ORDER BY id DESC LIMIT $${i++} OFFSET $${i++}`;

	const countResult = await sql.unsafe(countQuery, params as string[]);
	const total = Number((countResult[0] as { c: string | number })?.c ?? 0);

	const rowResult = await sql.unsafe(rowQuery, [
		...params,
		limit,
		offset,
	] as string[]);
	return { rows: rowResult as unknown as DbLog[], total };
}

pruneLogs().catch((err) => console.error("[DB] pruneLogs failed", err));
setInterval(
	() => {
		pruneLogs().catch((err) => console.error("[DB] pruneLogs failed", err));
	},
	60 * 60 * 1000,
).unref();

export async function insertOrder(record: OrderRecord): Promise<string> {
	const id = crypto.randomUUID();
	const extra = record as unknown as Record<string, string | number | null>;
	await sql`
    INSERT INTO orders (
      id, event, candle_open_ts, snapshot_seconds, direction,
      probability_up, confidence, threshold, order_amount_usdt,
      order_id, order_hash, execution_data, dry_run,
      entry_price_per_share, shares_bought, market_ends_at, market_id,
      fee_usdt, created_at,
      model_type, price_usdt, snapshot_price_usdt, candle_open_price,
      best_ask, best_bid, ask_liquidity_usdt, expected_return,
      signal_age_ms, book_fetch_ms, process_ms, config_json
    ) VALUES (
      ${id},
      ${record.event},
      ${record.candle_open_ts},
      ${record.snapshot_seconds},
      ${record.direction},
      ${record.probability_up},
      ${record.confidence},
      ${record.threshold},
      ${record.order_amount_usdt},
      ${record.order_id},
      ${record.order_hash},
      ${JSON.stringify(record.execution_data)},
      ${record.dry_run ? 1 : 0},
      ${record.entry_price_per_share ?? null},
      ${record.shares_bought ?? null},
      ${record.market_ends_at ?? null},
      ${record.market_id ?? null},
      ${record.fee_usdt ?? null},
      ${new Date().toISOString()},
      ${(extra.model_type as string | null) ?? null},
      ${(extra.price_usdt as number | null) ?? null},
      ${(extra.snapshot_price_usdt as number | null) ?? null},
      ${(extra.candle_open_price as number | null) ?? null},
      ${(extra.best_ask as number | null) ?? null},
      ${(extra.best_bid as number | null) ?? null},
      ${(extra.ask_liquidity_usdt as number | null) ?? null},
      ${(extra.expected_return as number | null) ?? null},
      ${(extra.signal_age_ms as number | null) ?? null},
      ${(extra.book_fetch_ms as number | null) ?? null},
      ${(extra.process_ms as number | null) ?? null},
      ${(extra.config_json as string | null) ?? null}
    )
  `;
	return id;
}

export async function updateActualFill(
	id: string,
	f: ActualFill,
): Promise<void> {
	await sql`
    UPDATE orders SET
      actual_price      = ${f.actual_price},
      actual_shares     = ${f.actual_shares},
      actual_fee_usdt   = ${f.actual_fee_usdt},
      actual_tx_hash    = ${f.actual_tx_hash},
      slippage_pct      = ${f.slippage_pct},
      actual_match_json = ${f.actual_match_json}
    WHERE id = ${id}
  `;
}

export async function settleOrder(
	id: string,
	result_status: string,
	resolved_outcome: string,
	gross_payout_usdt: string,
	fee_usdt: string,
	net_pnl_usdt: string,
	roi_pct: string,
): Promise<void> {
	await sql`
    UPDATE orders SET
      result_status     = ${result_status},
      resolved_outcome  = ${resolved_outcome},
      gross_payout_usdt = ${gross_payout_usdt},
      fee_usdt          = ${fee_usdt},
      net_pnl_usdt      = ${net_pnl_usdt},
      roi_pct           = ${roi_pct},
      resolved_at       = ${new Date().toISOString()}
    WHERE id = ${id}
  `;
}

export async function hasOrderForCandle(
	candleOpenTs: number,
): Promise<boolean> {
	const rows = await sql<
		{ count: string }[]
	>`SELECT COUNT(*) as count FROM orders WHERE candle_open_ts = ${candleOpenTs}`;
	return Number(rows[0]?.count ?? 0) > 0;
}

export async function getCalibration(
	dryRun: boolean,
	sinceMs = 0,
): Promise<CalibrationRow[]> {
	const dryRunInt = dryRun ? 1 : 0;
	type RawRow = {
		bucket: string;
		trades: string;
		wins: string;
		win_rate: string;
		avg_entry: number;
		net_pnl: number;
	};
	const coerce = (rows: RawRow[]): CalibrationRow[] =>
		rows.map((r) => ({
			bucket: Number(r.bucket),
			trades: Number(r.trades),
			wins: Number(r.wins),
			win_rate: Number(r.win_rate),
			avg_entry: Number(r.avg_entry),
			net_pnl: Number(r.net_pnl),
		}));
	if (sinceMs === 0) {
		return coerce(
			await sql<RawRow[]>`
      SELECT
        CAST(confidence * 20 AS INTEGER) / 20.0                           AS bucket,
        COUNT(*)                                                           AS trades,
        SUM(CASE WHEN result_status = 'WIN' THEN 1 ELSE 0 END)            AS wins,
        SUM(CASE WHEN result_status = 'WIN' THEN 1 ELSE 0 END)::numeric
          / COUNT(*)                                                       AS win_rate,
        AVG(entry_price_per_share::float / 1e18)                          AS avg_entry,
        SUM(net_pnl_usdt::float)                                          AS net_pnl
      FROM orders
      WHERE dry_run = ${dryRunInt} AND result_status IN ('WIN','LOSS')
      GROUP BY bucket
      ORDER BY bucket
    `,
		);
	}
	return coerce(
		await sql<RawRow[]>`
    SELECT
      CAST(confidence * 20 AS INTEGER) / 20.0                           AS bucket,
      COUNT(*)                                                           AS trades,
      SUM(CASE WHEN result_status = 'WIN' THEN 1 ELSE 0 END)            AS wins,
      SUM(CASE WHEN result_status = 'WIN' THEN 1 ELSE 0 END)::numeric
        / COUNT(*)                                                       AS win_rate,
      AVG(entry_price_per_share::float / 1e18)                          AS avg_entry,
      SUM(net_pnl_usdt::float)                                          AS net_pnl
    FROM orders
    WHERE dry_run = ${dryRunInt} AND result_status IN ('WIN','LOSS')
      AND candle_open_ts >= ${sinceMs}
    GROUP BY bucket
    ORDER BY bucket
  `,
	);
}

export async function getOrders(limit = 50, offset = 0): Promise<DbOrder[]> {
	return sql<
		DbOrder[]
	>`SELECT * FROM orders ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`;
}

export async function getOrderCount(): Promise<number> {
	const rows = await sql<
		{ count: string }[]
	>`SELECT COUNT(*) as count FROM orders`;
	return Number(rows[0]?.count ?? 0);
}

export async function getTrades(
	dryRun: boolean,
	limit = 20,
	offset = 0,
): Promise<DbOrder[]> {
	const dryRunInt = dryRun ? 1 : 0;
	return sql<
		DbOrder[]
	>`SELECT * FROM orders WHERE dry_run = ${dryRunInt} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`;
}

export async function getTradeCount(dryRun: boolean): Promise<number> {
	const dryRunInt = dryRun ? 1 : 0;
	const rows = await sql<
		{ count: string }[]
	>`SELECT COUNT(*) as count FROM orders WHERE dry_run = ${dryRunInt}`;
	return Number(rows[0]?.count ?? 0);
}

export async function getTradeStats(dryRun: boolean): Promise<PaperTradeStats> {
	const dryRunInt = dryRun ? 1 : 0;
	const rows = await sql<
		{
			total: string;
			pending: string;
			wins: string;
			losses: string;
			pushes: string;
			total_invested: string;
			total_gross_payout: string;
			total_fees: string;
			total_net_pnl: string;
			avg_roi_pct: string;
			win_rate: string;
		}[]
	>`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN result_status IS NULL OR result_status = 'PENDING' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN result_status = 'WIN'  THEN 1 ELSE 0 END) AS wins,
      SUM(CASE WHEN result_status = 'LOSS' THEN 1 ELSE 0 END) AS losses,
      SUM(CASE WHEN result_status = 'PUSH' THEN 1 ELSE 0 END) AS pushes,
      SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH') THEN order_amount_usdt::numeric ELSE 0 END) AS total_invested,
      SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH') THEN gross_payout_usdt::numeric ELSE 0 END) AS total_gross_payout,
      SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH') THEN fee_usdt::numeric          ELSE 0 END) AS total_fees,
      SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH') THEN net_pnl_usdt::numeric      ELSE 0 END) AS total_net_pnl,
      AVG(CASE WHEN result_status IN ('WIN','LOSS','PUSH') THEN roi_pct::numeric           ELSE NULL END) AS avg_roi_pct,
      CASE WHEN SUM(CASE WHEN result_status IN ('WIN','LOSS') THEN 1 ELSE 0 END) > 0
           THEN SUM(CASE WHEN result_status = 'WIN' THEN 1 ELSE 0 END)::numeric /
                SUM(CASE WHEN result_status IN ('WIN','LOSS') THEN 1 ELSE 0 END)
           ELSE 0
      END AS win_rate
    FROM orders
    WHERE dry_run = ${dryRunInt}
  `;
	const row = rows[0];
	return {
		total: Number(row?.total ?? 0),
		pending: Number(row?.pending ?? 0),
		wins: Number(row?.wins ?? 0),
		losses: Number(row?.losses ?? 0),
		pushes: Number(row?.pushes ?? 0),
		totalInvested: Number(row?.total_invested ?? 0),
		totalGrossPayout: Number(row?.total_gross_payout ?? 0),
		totalFees: Number(row?.total_fees ?? 0),
		totalNetPnl: Number(row?.total_net_pnl ?? 0),
		avgRoiPct: Number(row?.avg_roi_pct ?? 0),
		winRate: Number(row?.win_rate ?? 0),
	};
}

export async function getPendingSettlements(): Promise<PendingSettlement[]> {
	return sql<PendingSettlement[]>`
    SELECT id, dry_run, order_hash, market_id, direction, shares_bought,
           fee_usdt, order_amount_usdt, market_ends_at, candle_open_ts,
           entry_price_per_share, config_json
    FROM orders
    WHERE result_status IS NULL
      AND market_id      IS NOT NULL
      AND shares_bought  IS NOT NULL
      AND market_ends_at IS NOT NULL
  `;
}

export async function getOverview(): Promise<DashboardOverview> {
	const rows = await sql<
		{
			total: string;
			total_usdt: string;
			up_count: string;
			down_count: string;
		}[]
	>`
    SELECT
      COUNT(*)                                                      AS total,
      SUM(order_amount_usdt::numeric)                               AS total_usdt,
      SUM(CASE WHEN direction = 'UP'   THEN 1 ELSE 0 END)           AS up_count,
      SUM(CASE WHEN direction = 'DOWN' THEN 1 ELSE 0 END)           AS down_count
    FROM orders
    WHERE dry_run = 0
  `;
	const row = rows[0];
	return {
		totalOrders: Number(row?.total ?? 0),
		totalUsdt: Number(row?.total_usdt ?? 0),
		upCount: Number(row?.up_count ?? 0),
		downCount: Number(row?.down_count ?? 0),
	};
}

export async function getDirectionalPerformance(
	dryRun: boolean,
): Promise<DirectionalPerfRow[]> {
	const dryRunInt = dryRun ? 1 : 0;
	const rows = await sql<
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
      SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH')
               THEN net_pnl_usdt::float ELSE NULL END)         AS pnl
    FROM orders
    WHERE dry_run = ${dryRunInt}
      AND result_status IN ('WIN','LOSS','PUSH')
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

export async function getDailySummary(
	dryRun: boolean,
): Promise<DailySummaryRow[]> {
	const dryRunInt = dryRun ? 1 : 0;
	const rows = await sql<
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
      SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH')
               THEN net_pnl_usdt::float      ELSE NULL END) AS total_pnl,
      SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH')
               THEN order_amount_usdt::float ELSE NULL END) AS filled_usdt,
      CASE
        WHEN SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH')
                      THEN order_amount_usdt::float ELSE NULL END) > 0
        THEN SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH')
                      THEN net_pnl_usdt::float ELSE NULL END) /
             SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH')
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

export async function getTotalSettledCount(dryRun: boolean): Promise<number> {
	const dryRunInt = dryRun ? 1 : 0;
	const rows = await sql<
		{ c: string }[]
	>`SELECT COUNT(*) AS c FROM orders WHERE dry_run = ${dryRunInt} AND result_status IN ('WIN','LOSS','PUSH')`;
	return Number(rows[0]?.c ?? 0);
}

export async function getHourlyPerformance(
	dryRun: boolean,
	sinceMs = 0,
): Promise<HourlyPerfRow[]> {
	const MIN_TRADES_FOR_SIG = 20;
	const PERMUTATIONS = 2_000;
	const dryRunInt = dryRun ? 1 : 0;

	const rows = await sql<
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
      AND result_status IN ('WIN','LOSS','PUSH')
      AND candle_open_ts >= ${sinceMs}
    GROUP BY hour
    ORDER BY hour
  `;

	if (rows.length === 0) return [];

	const poolRows = await sql<{ outcome: number }[]>`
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

export async function insertSignal(record: SignalRecord): Promise<string> {
	const id = crypto.randomUUID();
	const created_at = new Date().toISOString();
	const src = record as unknown as Record<string, unknown>;

	const vals: Record<string, string | number | null> = { id, created_at };
	for (const c of SIGNAL_COLS) {
		const v = src[c];
		vals[c] =
			typeof v === "boolean"
				? v
					? 1
					: 0
				: typeof v === "number" || typeof v === "string"
					? v
					: null;
	}

	await sql`
    INSERT INTO signals (
      id, created_at,
      candle_open_ts, snapshot_seconds, direction, probability_up, confidence,
      model_type, price_usdt, snapshot_price_usdt, candle_open_price,
      outcome, reason, order_row_id, dry_run, market_id, market_ends_at,
      amount_usdt, entry_price, net_shares, fee_usdt, expected_return
    ) VALUES (
      ${vals.id as string},
      ${vals.created_at as string},
      ${vals.candle_open_ts as number | null},
      ${vals.snapshot_seconds as number | null},
      ${vals.direction as string | null},
      ${vals.probability_up as number | null},
      ${vals.confidence as number | null},
      ${vals.model_type as string | null},
      ${vals.price_usdt as number | null},
      ${vals.snapshot_price_usdt as number | null},
      ${vals.candle_open_price as number | null},
      ${vals.outcome as string},
      ${vals.reason as string | null},
      ${vals.order_row_id as string | null},
      ${vals.dry_run as number | null},
      ${vals.market_id as string | null},
      ${vals.market_ends_at as string | null},
      ${vals.amount_usdt as number | null},
      ${vals.entry_price as number | null},
      ${vals.net_shares as number | null},
      ${vals.fee_usdt as number | null},
      ${vals.expected_return as number | null}
    )
  `;
	return id;
}

export async function getSignals(
	limit: number,
	offset: number,
	outcome?: string,
	dryRun?: boolean | null,
): Promise<{ rows: DbSignal[]; total: number }> {
	const where: string[] = [];
	const args: (string | number)[] = [];
	let i = 1;
	if (outcome) {
		where.push(`outcome = $${i++}`);
		args.push(outcome);
	}
	if (dryRun === true) where.push("dry_run = 1");
	if (dryRun === false) where.push("dry_run = 0");

	const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

	const countResult = await sql.unsafe(
		`SELECT COUNT(*) as c FROM signals ${clause}`,
		args as string[],
	);
	const total = Number((countResult[0] as { c: string | number })?.c ?? 0);

	const rowResult = await sql.unsafe(
		`SELECT * FROM signals ${clause} ORDER BY created_at DESC LIMIT $${i++} OFFSET $${i++}`,
		[...args, limit, offset] as string[],
	);
	return { rows: rowResult as unknown as DbSignal[], total };
}

export async function getSignalStats(): Promise<SignalStats> {
	const byOutcome = await sql<{ outcome: string; count: number }[]>`
    SELECT outcome, COUNT(*) AS count FROM signals GROUP BY outcome ORDER BY count DESC
  `;
	const shadow = await sql<ShadowStatRow[]>`
    SELECT
      CASE WHEN reason LIKE 'Edge%'         THEN 'MIN_EDGE'
           WHEN reason LIKE 'Entry price%'  THEN 'MAX_ENTRY_PRICE'
           WHEN reason LIKE 'UT Bot%'       THEN 'UT_BOT'
           ELSE 'other' END                                                   AS rule,
      COUNT(*)                                                                AS skipped,
      SUM(CASE WHEN shadow_status IN ('WIN','LOSS','PUSH') THEN 1 ELSE 0 END) AS settled,
      SUM(CASE WHEN shadow_status = 'WIN'  THEN 1 ELSE 0 END)                AS wins,
      SUM(CASE WHEN shadow_status = 'LOSS' THEN 1 ELSE 0 END)                AS losses,
      COALESCE(SUM(shadow_net_pnl), 0)                                        AS net_pnl
    FROM signals
    WHERE outcome = 'SKIPPED'
    GROUP BY rule
  `;
	return { byOutcome, shadow };
}

export async function getPendingShadows(): Promise<PendingShadow[]> {
	return sql<PendingShadow[]>`
    SELECT id, candle_open_ts, direction, market_id, market_ends_at,
           amount_usdt, net_shares
    FROM signals
    WHERE outcome = 'SKIPPED'
      AND shadow_status  IS NULL
      AND market_id      IS NOT NULL
      AND market_ends_at IS NOT NULL
      AND net_shares     IS NOT NULL
      AND amount_usdt    IS NOT NULL
  `;
}

export async function settleShadow(
	id: string,
	status: string,
	pnl: number,
): Promise<void> {
	await sql`UPDATE signals SET shadow_status = ${status}, shadow_net_pnl = ${pnl}, shadow_resolved_at = ${new Date().toISOString()} WHERE id = ${id}`;
}

export interface EntryPriceBucketRow {
	entry: number;
	trades: number;
	wins: number;
	net_pnl: number;
}

export async function getEntryPriceBreakdown(
	dryRun: boolean,
): Promise<EntryPriceBucketRow[]> {
	const dryRunInt = dryRun ? 1 : 0;
	const rows = await sql<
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

export interface EdgeBucketRow {
	edge_bucket: string;
	trades: number;
	wins: number;
	net_pnl: number;
}

export async function getEdgeBreakdown(
	dryRun: boolean,
): Promise<EdgeBucketRow[]> {
	const dryRunInt = dryRun ? 1 : 0;
	const rows = await sql<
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
