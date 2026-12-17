import type { DbLog } from "../../domain/types";
import type { IDatabasePool } from "./DatabaseClient";
import type { ILogRepository } from "./interfaces";

const LOG_KEEP_ROWS = 50_000;

export class LogRepository implements ILogRepository {
	private pruneTimer: ReturnType<typeof setInterval> | null = null;
	private onPruneCallback: (() => void) | null = null;

	constructor(private readonly db: IDatabasePool) {}

	setOnPrune(cb: () => void): void {
		this.onPruneCallback = cb;
	}

	startPruneSchedule(): void {
		this.pruneLogs().catch((err) =>
			console.error("[DB] pruneLogs failed", err),
		);
		this.pruneTimer = setInterval(
			() => {
				this.pruneLogs().catch((err) =>
					console.error("[DB] pruneLogs failed", err),
				);
			},
			60 * 60 * 1000,
		);
		this.pruneTimer.unref();
	}

	stopPruneSchedule(): void {
		if (this.pruneTimer) {
			clearInterval(this.pruneTimer);
			this.pruneTimer = null;
		}
	}

	async insertLog(
		ts: string,
		tag: string,
		message: string,
		data: string | null,
		ref: string | null = null,
		dryRun: boolean | null = null,
		candleOpenTs: number | null = null,
		snapshotSeconds: number | null = null,
	): Promise<void> {
		const dryRunInt = dryRun === true ? 1 : dryRun === false ? 0 : null;
		await this.db.sql`
      INSERT INTO logs (ts, tag, message, data, ref, dry_run, candle_open_ts, snapshot_seconds)
      VALUES (${ts}, ${tag}, ${message}, ${data}, ${ref}, ${dryRunInt}, ${candleOpenTs}, ${snapshotSeconds})
    `;
	}

	async pruneLogs(): Promise<void> {
		await this.db.sql`
      DELETE FROM logs WHERE id <= (SELECT MAX(id) FROM logs) - ${LOG_KEEP_ROWS}
    `;
		this.onPruneCallback?.();
	}

	async getLogTags(dryRun: boolean | null = null): Promise<string[]> {
		if (dryRun === true) {
			const rows = await this.db.sql<
				{ tag: string }[]
			>`SELECT DISTINCT tag FROM logs WHERE dry_run = 1 ORDER BY tag`;
			return rows.map((r) => r.tag);
		}
		if (dryRun === false) {
			const rows = await this.db.sql<
				{ tag: string }[]
			>`SELECT DISTINCT tag FROM logs WHERE dry_run = 0 ORDER BY tag`;
			return rows.map((r) => r.tag);
		}
		const rows = await this.db.sql<
			{ tag: string }[]
		>`SELECT DISTINCT tag FROM logs ORDER BY tag`;
		return rows.map((r) => r.tag);
	}

	async getLogs(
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

		const countResult = await this.db.sql.unsafe(
			countQuery,
			params as string[],
		);
		const firstRow = countResult[0] as unknown as
			| { c?: string | number }
			| undefined;
		const total = Number(firstRow?.c ?? 0);

		const rowResult = await this.db.sql.unsafe(rowQuery, [
			...params,
			limit,
			offset,
		] as string[]);
		return { rows: rowResult as unknown as DbLog[], total };
	}

	async getLogsForCandle(candleOpenTs: number, limit = 300): Promise<DbLog[]> {
		return this.db.sql<DbLog[]>`
			SELECT * FROM logs
			WHERE candle_open_ts = ${candleOpenTs}
			   OR ref = ${String(candleOpenTs)}
			   OR data LIKE ${`%"candle_open_ts":${candleOpenTs}%`}
			ORDER BY id DESC
			LIMIT ${limit}
		`;
	}

	async getLogsNewerThan(
		afterId: number,
		tag?: string,
		search?: string,
		ref?: string,
		dryRun?: boolean | null,
		limit = 500,
	): Promise<DbLog[]> {
		const { where, params, nextIdx } = this.buildFilterWhere(
			tag,
			search,
			ref,
			dryRun,
		);
		where.push(`id > $${nextIdx}`);
		params.push(afterId);
		const clause = `WHERE ${where.join(" AND ")}`;
		const query = `SELECT * FROM logs ${clause} ORDER BY id DESC LIMIT $${nextIdx + 1}`;
		const rows = await this.db.sql.unsafe(query, [
			...params,
			limit,
		] as string[]);
		return rows as unknown as DbLog[];
	}

	async getLogsBefore(
		beforeId: number,
		limit: number,
		tag?: string,
		search?: string,
		ref?: string,
		dryRun?: boolean | null,
	): Promise<DbLog[]> {
		const { where, params, nextIdx } = this.buildFilterWhere(
			tag,
			search,
			ref,
			dryRun,
		);
		where.push(`id < $${nextIdx}`);
		params.push(beforeId);
		const clause = `WHERE ${where.join(" AND ")}`;
		const query = `SELECT * FROM logs ${clause} ORDER BY id DESC LIMIT $${nextIdx + 1}`;
		const rows = await this.db.sql.unsafe(query, [
			...params,
			limit,
		] as string[]);
		return rows as unknown as DbLog[];
	}

	private buildFilterWhere(
		tag?: string,
		search?: string,
		ref?: string,
		dryRun?: boolean | null,
	): { where: string[]; params: (string | number)[]; nextIdx: number } {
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
		return { where, params, nextIdx: i };
	}
}
