import { AsyncLocalStorage } from "node:async_hooks";
import { config } from "./config";
import { insertLog } from "./db";

const SECRET_KEY = /private|secret|password|token|jwt|signature|api[-_]?key/i;

const store = new AsyncLocalStorage<{ ref: string }>();

export function withLogRef<T>(ref: string | number, fn: () => T): T {
	return store.run({ ref: String(ref) }, fn);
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

export function log(tag: string, message: string, data?: unknown) {
	const ts = new Date().toISOString();
	const json = data !== undefined ? JSON.stringify(redact(data)) : null;

	console.log(
		json
			? `[${ts}] [${tag}] ${message} ${json}`
			: `[${ts}] [${tag}] ${message}`,
	);

	insertLog(
		ts,
		tag,
		message,
		json,
		store.getStore()?.ref ?? null,
		config.dryRun,
	).catch((err) => console.error("[LOGGER] failed to persist log", err));
}
