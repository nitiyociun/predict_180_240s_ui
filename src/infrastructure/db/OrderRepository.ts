import type {
	ActualFill,
	DashboardOverview,
	DbOrder,
	OrderRecord,
	PaperTradeStats,
	PendingExitMonitor,
	PendingSettlement,
} from "../../domain/types";
import type { IDatabasePool } from "./DatabaseClient";
import type { IOrderRepository, TradeTableFilters } from "./interfaces";

export class OrderRepository implements IOrderRepository {
	constructor(private readonly db: IDatabasePool) {}

	async insertOrder(record: OrderRecord): Promise<string> {
		const id = crypto.randomUUID();
		const extra = record as unknown as Record<string, string | number | null>;
		await this.db.sql`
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

	async updateActualFill(id: string, f: ActualFill): Promise<void> {
		await this.db.sql`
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

	async settleOrder(
		id: string,
		result_status: string,
		resolved_outcome: string,
		gross_payout_usdt: string,
		fee_usdt: string,
		net_pnl_usdt: string,
		roi_pct: string,
	): Promise<void> {
		await this.db.sql`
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

	async hasOrderForCandle(
		candleOpenTs: number,
		dryRun: boolean,
	): Promise<boolean> {
		const dryRunInt = dryRun ? 1 : 0;
		const rows = await this.db.sql<
			{ count: string }[]
		>`SELECT COUNT(*) as count FROM orders WHERE candle_open_ts = ${candleOpenTs} AND dry_run = ${dryRunInt}`;
		return Number(rows[0]?.count ?? 0) > 0;
	}

	async getOrders(
		limit = 50,
		offset = 0,
		dryRun: boolean | null = null,
	): Promise<DbOrder[]> {
		if (dryRun !== null) {
			const dryRunInt = dryRun ? 1 : 0;
			return this.db.sql<
				DbOrder[]
			>`SELECT * FROM orders WHERE dry_run = ${dryRunInt} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`;
		}
		return this.db.sql<
			DbOrder[]
		>`SELECT * FROM orders ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`;
	}

	async getOrdersForCandle(
		candleOpenTs: number,
		limit = 100,
	): Promise<DbOrder[]> {
		return this.db.sql<DbOrder[]>`
			SELECT * FROM orders
			WHERE candle_open_ts = ${candleOpenTs}
			ORDER BY created_at DESC
			LIMIT ${limit}
		`;
	}

	async getOrderCount(dryRun: boolean | null = null): Promise<number> {
		if (dryRun !== null) {
			const dryRunInt = dryRun ? 1 : 0;
			const rows = await this.db.sql<
				{ count: string }[]
			>`SELECT COUNT(*) as count FROM orders WHERE dry_run = ${dryRunInt}`;
			return Number(rows[0]?.count ?? 0);
		}
		const rows = await this.db.sql<
			{ count: string }[]
		>`SELECT COUNT(*) as count FROM orders`;
		return Number(rows[0]?.count ?? 0);
	}

	async getTrades(dryRun: boolean, limit = 20, offset = 0): Promise<DbOrder[]> {
		const dryRunInt = dryRun ? 1 : 0;
		return this.db.sql<
			DbOrder[]
		>`SELECT * FROM orders WHERE dry_run = ${dryRunInt} ORDER BY created_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`;
	}

	async getTradesFiltered(
		dryRun: boolean,
		limit: number,
		offset: number,
		filters: TradeTableFilters,
	): Promise<{ rows: DbOrder[]; total: number }> {
		const where = ["dry_run = $1"];
		const args: (string | number)[] = [dryRun ? 1 : 0];
		if (filters.snapshotSeconds !== undefined) {
			where.push(`snapshot_seconds = $${args.length + 1}`);
			args.push(filters.snapshotSeconds);
		}
		if (filters.direction) {
			where.push(`direction = $${args.length + 1}`);
			args.push(filters.direction);
		}
		if (filters.resultStatus === "OPEN") {
			where.push("result_status IS NULL");
		} else if (filters.resultStatus) {
			where.push(`result_status = $${args.length + 1}`);
			args.push(filters.resultStatus);
		}
		const clause = `WHERE ${where.join(" AND ")}`;
		const countRows = await this.db.sql.unsafe(
			`SELECT COUNT(*) AS count FROM orders ${clause}`,
			args as string[],
		);
		const total = Number(
			(countRows[0] as { count?: number | string } | undefined)?.count ?? 0,
		);
		const rows = await this.db.sql.unsafe(
			`SELECT * FROM orders ${clause} ORDER BY created_at DESC, id DESC LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
			[...args, limit, offset] as string[],
		);
		return { rows: rows as unknown as DbOrder[], total };
	}

	async getTradesNewerThan(
		dryRun: boolean,
		sinceCreatedAt: string,
		limit = 200,
	): Promise<DbOrder[]> {
		const dryRunInt = dryRun ? 1 : 0;
		return this.db.sql<DbOrder[]>`
      SELECT * FROM orders
      WHERE dry_run = ${dryRunInt} AND created_at >= ${sinceCreatedAt}
      ORDER BY created_at DESC, id DESC
      LIMIT ${limit}
    `;
	}

	async getTradesBefore(
		dryRun: boolean,
		beforeCreatedAt: string,
		limit: number,
	): Promise<DbOrder[]> {
		const dryRunInt = dryRun ? 1 : 0;
		return this.db.sql<DbOrder[]>`
      SELECT * FROM orders
      WHERE dry_run = ${dryRunInt} AND created_at <= ${beforeCreatedAt}
      ORDER BY created_at DESC, id DESC
      LIMIT ${limit}
    `;
	}

	async getTradeCount(dryRun: boolean): Promise<number> {
		const dryRunInt = dryRun ? 1 : 0;
		const rows = await this.db.sql<
			{ count: string }[]
		>`SELECT COUNT(*) as count FROM orders WHERE dry_run = ${dryRunInt}`;
		return Number(rows[0]?.count ?? 0);
	}

	async getTradeStats(dryRun: boolean): Promise<PaperTradeStats> {
		const dryRunInt = dryRun ? 1 : 0;
		const rows = await this.db.sql<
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
        SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH','EXITED') THEN order_amount_usdt::numeric ELSE 0 END) AS total_invested,
        SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH','EXITED') THEN gross_payout_usdt::numeric ELSE 0 END) AS total_gross_payout,
        SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH','EXITED') THEN fee_usdt::numeric          ELSE 0 END) AS total_fees,
        SUM(CASE WHEN result_status IN ('WIN','LOSS','PUSH','EXITED') THEN net_pnl_usdt::numeric      ELSE 0 END) AS total_net_pnl,
        AVG(CASE WHEN result_status IN ('WIN','LOSS','PUSH','EXITED') THEN roi_pct::numeric           ELSE NULL END) AS avg_roi_pct,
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

	async getPendingSettlements(): Promise<PendingSettlement[]> {
		return this.db.sql<PendingSettlement[]>`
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

	async getOrderSettlementState(id: string): Promise<{
		result_status: string | null;
	} | null> {
		const rows = await this.db.sql<{ result_status: string | null }[]>`
      SELECT result_status FROM orders WHERE id = ${id} LIMIT 1
    `;
		return rows[0] ?? null;
	}

	async getPendingExitMonitors(): Promise<PendingExitMonitor[]> {
		const orders = await this.db.sql<
			Omit<PendingExitMonitor, "signal_price_btc">[]
		>`
      SELECT id, dry_run, market_id, direction, shares_bought, fee_usdt,
             order_amount_usdt, market_ends_at, candle_open_ts,
             candle_open_price
      FROM orders
      WHERE result_status IS NULL
        AND market_id IS NOT NULL
        AND shares_bought IS NOT NULL
        AND market_ends_at IS NOT NULL
        AND market_ends_at > ${new Date().toISOString()}
    `;
		if (orders.length === 0) return [];

		const refs = [...new Set(orders.map((o) => String(o.candle_open_ts)))];
		const exitLogs = await this.db.sql<
			{ ref: string | null; dry_run: number | null; data: string | null }[]
		>`
      SELECT ref, dry_run, data
      FROM logs
      WHERE tag = 'EXIT'
        AND ref = ANY(${refs})
        AND data IS NOT NULL
      ORDER BY id ASC
    `;

		const result: PendingExitMonitor[] = [];
		for (const order of orders) {
			let stopped = false;
			let signalPriceBtc: number | null = null;
			for (const l of exitLogs) {
				if (l.ref !== String(order.candle_open_ts)) continue;
				if (l.dry_run !== null && l.dry_run !== order.dry_run) continue;
				try {
					const d = JSON.parse(l.data ?? "{}") as {
						recordId?: string;
						status?: string;
						S?: number;
					};
					if (d.recordId && d.recordId !== order.id) continue;
					if (
						d.status === "EXITED" ||
						d.status === "EXIT_FAILED" ||
						d.status === "SKIPPED"
					) {
						stopped = true;
					}
					if (typeof d.S === "number" && Number.isFinite(d.S)) {
						signalPriceBtc = d.S;
					}
				} catch {
					// ignore malformed log json
				}
			}
			if (!stopped) {
				result.push({ ...order, signal_price_btc: signalPriceBtc });
			}
		}
		return result;
	}

	async getOverview(dryRun = false): Promise<DashboardOverview> {
		const dryRunInt = dryRun ? 1 : 0;
		const rows = await this.db.sql<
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
      WHERE dry_run = ${dryRunInt}
    `;
		const row = rows[0];
		return {
			totalOrders: Number(row?.total ?? 0),
			totalUsdt: Number(row?.total_usdt ?? 0),
			upCount: Number(row?.up_count ?? 0),
			downCount: Number(row?.down_count ?? 0),
		};
	}
}
