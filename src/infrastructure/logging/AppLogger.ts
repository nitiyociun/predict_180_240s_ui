import { AsyncLocalStorage } from "node:async_hooks";
import type { ILogRepository } from "../db/interfaces";

const SECRET_KEY = /private|secret|password|token|jwt|signature|api[-_]?key/i;

export interface LogContext {
	ref?: string | null;
	dryRun?: boolean | null;
	candleOpenTs?: number | null;
	snapshotSeconds?: number | null;
}

function redact(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(redact);
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value as Record<string, unknown>).map(([k, v]) => [
				k,
				SECRET_KEY.test(k) ? "[redacted]" : redact(v),
			]),
		);
	}
	return value;
}

export class AppLogger {
	private readonly store = new AsyncLocalStorage<LogContext>();

	constructor(
		private readonly logRepo: ILogRepository | null,
		private readonly defaultDryRun: boolean,
	) {}

	withContext<T>(ctx: LogContext, fn: () => T): T {
		const prev = this.store.getStore();
		return this.store.run(
			{
				ref: ctx.ref !== undefined ? ctx.ref : prev?.ref,
				dryRun: ctx.dryRun !== undefined ? ctx.dryRun : prev?.dryRun,
				candleOpenTs:
					ctx.candleOpenTs !== undefined
						? ctx.candleOpenTs
						: prev?.candleOpenTs,
				snapshotSeconds:
					ctx.snapshotSeconds !== undefined
						? ctx.snapshotSeconds
						: prev?.snapshotSeconds,
			},
			fn,
		);
	}

	withLogRef<T>(
		ref: string | number,
		fn: () => T,
		dryRun?: boolean | null,
		predictionContext?: {
			candleOpenTs: number | null;
			snapshotSeconds: number | null;
		},
	): T {
		return this.withContext(
			{
				ref: String(ref),
				...(dryRun !== undefined ? { dryRun } : {}),
				...(predictionContext ?? {}),
			},
			fn,
		);
	}

	log(tag: string, message: string, data?: unknown): void {
		this.emit("info", tag, message, data);
	}

	warn(tag: string, message: string, data?: unknown): void {
		this.emit("warn", tag, message, data);
	}

	error(tag: string, message: string, data?: unknown): void {
		this.emit("error", tag, message, data);
	}

	private emit(
		level: "info" | "warn" | "error",
		tag: string,
		message: string,
		data?: unknown,
	): void {
		const ts = new Date().toISOString();
		const json = data !== undefined ? JSON.stringify(redact(data)) : null;
		const line = json
			? `[${ts}] [${tag}] ${message} ${json}`
			: `[${ts}] [${tag}] ${message}`;

		if (level === "error") console.error(line);
		else if (level === "warn") console.warn(line);
		else console.log(line);

		if (!this.logRepo) return;
		const ctx = this.store.getStore();
		const dryRun = ctx?.dryRun !== undefined ? ctx.dryRun : this.defaultDryRun;
		// disable on reverhost
		this.logRepo
			.insertLog(
				ts,
				tag,
				message,
				json,
				ctx?.ref ?? null,
				dryRun,
				ctx?.candleOpenTs ?? null,
				ctx?.snapshotSeconds ?? null,
			)
			.catch((err) => console.error("[LOGGER] failed to persist log", err));
	}
}
