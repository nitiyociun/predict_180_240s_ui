import postgres, { type ReservedSql, type Sql } from "postgres";

export interface DatabasePoolConfig {
	url: string;
	max: number;
	min: number;
	idleTimeoutSec: number;
	connectTimeoutSec: number;
	queueTimeoutSec: number;
	queryTimeoutSec: number;
	maxLifetimeSec: number;
	onConnectionClose?: (connectionId: number, error?: Error) => void;
}

export interface IDatabasePool {
	readonly sql: Sql;
	healthCheck(): Promise<boolean>;
	withConnection<T>(fn: (conn: ReservedSql) => Promise<T>): Promise<T>;
	close(timeoutSec?: number): Promise<void>;
}

export class DatabaseClient implements IDatabasePool {
	readonly sql: Sql;
	private closed = false;
	private closingPromise: Promise<void> | null = null;

	constructor(poolConfig: DatabasePoolConfig | string) {
		const opts: DatabasePoolConfig =
			typeof poolConfig === "string"
				? {
						url: poolConfig,
						max: 10,
						min: 0,
						idleTimeoutSec: 30,
						connectTimeoutSec: 10,
						queueTimeoutSec: 10,
						queryTimeoutSec: 30,
						maxLifetimeSec: 1800,
					}
				: poolConfig;

		this.sql = postgres(opts.url, {
			max: opts.max,
			min: opts.min,
			idle_timeout: opts.idleTimeoutSec,
			connect_timeout: opts.connectTimeoutSec,
			queue_timeout: opts.queueTimeoutSec,
			query_timeout: opts.queryTimeoutSec,
			max_lifetime: opts.maxLifetimeSec,
			onnotice: false,
			onclose: (connId, err) => {
				if (this.closed || !opts.onConnectionClose || !err) return;
				const code = (err as { code?: string }).code;
				if (code === "CONNECTION_DESTROYED") return;
				opts.onConnectionClose(connId, err);
			},
		});
	}

	async healthCheck(): Promise<boolean> {
		if (this.closed) return false;
		try {
			await this.sql`SELECT 1`;
			return true;
		} catch {
			return false;
		}
	}

	async withConnection<T>(fn: (conn: ReservedSql) => Promise<T>): Promise<T> {
		if (this.closed) {
			throw new Error("Database pool is closed");
		}
		const conn = await this.sql.reserve();
		try {
			return await fn(conn);
		} finally {
			conn.release();
		}
	}

	async close(timeoutSec = 5): Promise<void> {
		if (this.closed) return;
		if (this.closingPromise) return this.closingPromise;

		this.closed = true;
		this.closingPromise = this.sql.end({ timeout: timeoutSec });
		try {
			await this.closingPromise;
		} finally {
			this.closingPromise = null;
		}
	}
}
