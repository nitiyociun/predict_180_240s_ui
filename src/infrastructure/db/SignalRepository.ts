import type {
	DbSignal,
	PendingShadow,
	ShadowStatRow,
	SignalRecord,
	SignalStats,
} from "../../domain/types";
import type { IDatabasePool } from "./DatabaseClient";
import type { ISignalRepository } from "./interfaces";

// Include the linked order's current settlement state in every feed query.
const SIGNAL_SELECT = `SELECT signals.*,
	orders.result_status AS order_result_status,
	orders.net_pnl_usdt AS order_net_pnl_usdt,
	orders.resolved_at AS order_resolved_at
	FROM signals LEFT JOIN orders ON orders.id = signals.order_row_id`;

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

export class SignalRepository implements ISignalRepository {
	constructor(private readonly db: IDatabasePool) {}

	async insertSignal(record: SignalRecord): Promise<string> {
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

		await this.db.sql`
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

	async getSignals(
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

		const countResult = await this.db.sql.unsafe(
			`SELECT COUNT(*) as c FROM signals ${clause}`,
			args as string[],
		);
		const firstRow = countResult[0] as unknown as
			| { c?: string | number }
			| undefined;
		const total = Number(firstRow?.c ?? 0);

		const rowResult = await this.db.sql.unsafe(
			`SELECT * FROM (${SIGNAL_SELECT}) AS feed ${clause} ORDER BY created_at DESC, id DESC LIMIT $${i++} OFFSET $${i++}`,
			[...args, limit, offset] as string[],
		);
		return { rows: rowResult as unknown as DbSignal[], total };
	}

	async getSignalsForCandle(
		candleOpenTs: number,
		limit = 100,
	): Promise<DbSignal[]> {
		return this.db.sql<DbSignal[]>`
			SELECT * FROM signals
			WHERE candle_open_ts = ${candleOpenTs}
			ORDER BY created_at DESC
			LIMIT ${limit}
		`;
	}

	async getSignalsNewerThan(
		sinceCreatedAt: string,
		outcome?: string,
		dryRun?: boolean | null,
		limit = 200,
	): Promise<DbSignal[]> {
		const { where, args, nextIdx } = this.buildFilterWhere(outcome, dryRun);
		where.push(`created_at >= $${nextIdx}`);
		args.push(sinceCreatedAt);
		const clause = `WHERE ${where.join(" AND ")}`;
		const query = `SELECT * FROM (${SIGNAL_SELECT}) AS feed ${clause} ORDER BY created_at DESC, id DESC LIMIT $${nextIdx + 1}`;
		const rows = await this.db.sql.unsafe(query, [...args, limit] as string[]);
		return rows as unknown as DbSignal[];
	}

	async getSignalsBefore(
		beforeCreatedAt: string,
		limit: number,
		outcome?: string,
		dryRun?: boolean | null,
	): Promise<DbSignal[]> {
		const { where, args, nextIdx } = this.buildFilterWhere(outcome, dryRun);
		where.push(`created_at <= $${nextIdx}`);
		args.push(beforeCreatedAt);
		const clause = `WHERE ${where.join(" AND ")}`;
		const query = `SELECT * FROM (${SIGNAL_SELECT}) AS feed ${clause} ORDER BY created_at DESC, id DESC LIMIT $${nextIdx + 1}`;
		const rows = await this.db.sql.unsafe(query, [...args, limit] as string[]);
		return rows as unknown as DbSignal[];
	}

	private buildFilterWhere(
		outcome?: string,
		dryRun?: boolean | null,
	): { where: string[]; args: (string | number)[]; nextIdx: number } {
		const where: string[] = [];
		const args: (string | number)[] = [];
		let i = 1;
		if (outcome) {
			where.push(`outcome = $${i++}`);
			args.push(outcome);
		}
		if (dryRun === true) where.push("dry_run = 1");
		if (dryRun === false) where.push("dry_run = 0");
		return { where, args, nextIdx: i };
	}

	async getSignalStats(dryRun: boolean | null = null): Promise<SignalStats> {
		if (dryRun === null) {
			const byOutcome = await this.db.sql<{ outcome: string; count: number }[]>`
        SELECT outcome, COUNT(*) AS count FROM signals GROUP BY outcome ORDER BY count DESC
      `;
			const shadow = await this.db.sql<ShadowStatRow[]>`
        SELECT
          CASE WHEN reason LIKE 'no_liquidity:%' THEN 'NO_LIQUIDITY'
               WHEN reason LIKE 'Edge%'         THEN 'MIN_EDGE'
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

		const dryRunInt = dryRun ? 1 : 0;
		const byOutcome = await this.db.sql<{ outcome: string; count: number }[]>`
      SELECT outcome, COUNT(*) AS count
      FROM signals
      WHERE dry_run = ${dryRunInt}
      GROUP BY outcome
      ORDER BY count DESC
    `;
		const shadow = await this.db.sql<ShadowStatRow[]>`
      SELECT
        CASE WHEN reason LIKE 'no_liquidity:%' THEN 'NO_LIQUIDITY'
             WHEN reason LIKE 'Edge%'         THEN 'MIN_EDGE'
             WHEN reason LIKE 'Entry price%'  THEN 'MAX_ENTRY_PRICE'
             WHEN reason LIKE 'UT Bot%'       THEN 'UT_BOT'
             ELSE 'other' END                                                   AS rule,
        COUNT(*)                                                                AS skipped,
        SUM(CASE WHEN shadow_status IN ('WIN','LOSS','PUSH') THEN 1 ELSE 0 END) AS settled,
        SUM(CASE WHEN shadow_status = 'WIN'  THEN 1 ELSE 0 END)                AS wins,
        SUM(CASE WHEN shadow_status = 'LOSS' THEN 1 ELSE 0 END)                AS losses,
        COALESCE(SUM(shadow_net_pnl), 0)                                        AS net_pnl
      FROM signals
      WHERE outcome = 'SKIPPED' AND dry_run = ${dryRunInt}
      GROUP BY rule
    `;
		return { byOutcome, shadow };
	}

	async getPendingShadows(): Promise<PendingShadow[]> {
		return this.db.sql<PendingShadow[]>`
      SELECT id, candle_open_ts, direction, market_id, market_ends_at,
             amount_usdt, net_shares, dry_run
      FROM signals
      WHERE (outcome = 'SKIPPED'
          OR (outcome = 'REJECTED'
              AND reason LIKE '180s snapshot requires confidence strictly above %'))
        AND shadow_status  IS NULL
        AND market_id      IS NOT NULL
        AND market_ends_at IS NOT NULL
        AND net_shares     IS NOT NULL
        AND amount_usdt    IS NOT NULL
    `;
	}

	async updateShadowQuote(
		id: string,
		quote: Pick<
			SignalRecord,
			| "market_id"
			| "market_ends_at"
			| "amount_usdt"
			| "entry_price"
			| "net_shares"
			| "fee_usdt"
			| "expected_return"
		>,
	): Promise<void> {
		await this.db.sql`
      UPDATE signals
      SET market_id = ${quote.market_id ?? null},
          market_ends_at = ${quote.market_ends_at ?? null},
          amount_usdt = ${quote.amount_usdt ?? null},
          entry_price = ${quote.entry_price ?? null},
          net_shares = ${quote.net_shares ?? null},
          fee_usdt = ${quote.fee_usdt ?? null},
          expected_return = ${quote.expected_return ?? null}
      WHERE id = ${id}
    `;
	}

	async settleShadow(id: string, status: string, pnl: number): Promise<void> {
		await this.db.sql`
      UPDATE signals
      SET shadow_status = ${status},
          shadow_net_pnl = ${pnl},
          shadow_resolved_at = ${new Date().toISOString()}
      WHERE id = ${id}
    `;
	}
}
