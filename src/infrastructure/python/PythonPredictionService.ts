import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parsePythonPrediction } from "../../domain/PythonPredictionPayload";
import type { PythonPredictionPayload } from "../../domain/types";
import type { AppLogger } from "../logging/AppLogger";

export { parsePythonPrediction };

const PROCESS_TIMEOUT_MS = 15 * 60 * 1000;
const RESTART_DELAY_MS = 2_000;
const STREAM_DRAIN_TIMEOUT_MS = 5_000;

async function pythonEnvironment(
	projectPath: string,
): Promise<Record<string, string>> {
	const pythonEnvKeys = new Set<string>();
	try {
		const envFile = await readFile(join(projectPath, ".env"), "utf8");
		for (const line of envFile.split(/\r?\n/)) {
			const key = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/)?.[1];
			if (key) pythonEnvKeys.add(key);
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}

	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value === undefined || key === "DATABASE_URL") continue;
		if (!key.startsWith("PG") && !pythonEnvKeys.has(key)) env[key] = value;
	}
	return env;
}

type PythonChild = {
	stdout: ReadableStream<Uint8Array> | null;
	exited: Promise<number>;
	kill: (signal?: number | NodeJS.Signals) => void;
};

type SpawnOptions = {
	cwd: string;
	env: Record<string, string>;
	stdin: "ignore";
	stdout: "pipe";
	stderr: "ignore";
};

export type PythonSpawn = (
	command: string[],
	options: SpawnOptions,
) => PythonChild;

export class PythonPredictionService {
	private running = false;
	private supervisor: Promise<void> | null = null;
	private child: PythonChild | null = null;

	constructor(
		private readonly projectPath: string,
		private readonly executable: string,
		private readonly logger: AppLogger,
		private readonly onPrediction: (
			payload: PythonPredictionPayload,
		) => Promise<unknown>,
		private readonly spawnProcess: PythonSpawn = (command, options) =>
			Bun.spawn(command, options) as PythonChild,
	) {}

	assertConfigured(): void {
		const missing = [
			!this.projectPath && "PYTHON_PROJECT_PATH",
			!this.executable && "PYTHON_EXECUTABLE",
		].filter((name): name is string => Boolean(name));
		if (missing.length > 0) {
			throw new Error(
				`Cannot start prediction worker; set ${missing.join(" and ")} in the Bun .env file.`,
			);
		}
	}

	start(): void {
		if (this.running) return;
		this.assertConfigured();
		this.running = true;
		this.supervisor = this.runLoop();
		this.logger.log("PYTHON", "Starting prediction CLI", {
			projectPath: this.projectPath,
			executable: this.executable,
		});
	}

	async stop(): Promise<void> {
		this.running = false;
		if (this.child) await this.terminate(this.child);
		await this.supervisor;
		this.supervisor = null;
		this.child = null;
	}

	private async runLoop(): Promise<void> {
		while (this.running) {
			try {
				const result = await this.runOnce();
				if (result.timedOut) {
					this.logger.error(
						"PYTHON",
						"Prediction CLI timed out and was stopped",
					);
				} else if (result.exitCode !== 0 && this.running) {
					this.logger.error("PYTHON", "Prediction CLI exited with a failure", {
						exitCode: result.exitCode,
					});
				}
			} catch (error) {
				if (this.child) await this.terminate(this.child);
				this.logger.error("PYTHON", "Could not run prediction CLI", {
					error: error instanceof Error ? error.message : String(error),
				});
			}
			if (this.running)
				await new Promise((resolve) => setTimeout(resolve, RESTART_DELAY_MS));
		}
	}

	private async runOnce(): Promise<{
		exitCode: number;
		timedOut: boolean;
	}> {
		const args = [this.executable, "main.py", "live"];
		const child = this.spawnProcess(args, {
			cwd: this.projectPath,
			// The worker consumes stdout. Suppress the Python webhook for this child
			// so the HTTP server does not process the same prediction again.
			env: {
				...(await pythonEnvironment(this.projectPath)),
				LIVE_PREDICTIONS_WEBHOOK_URL: "",
			},
			stdin: "ignore",
			stdout: "pipe",
			stderr: "ignore",
		});
		this.child = child;
		const stdoutTask = this.readLines(child.stdout, async (line) => {
			if (!line.trim()) return;
			let value: unknown;
			try {
				value = JSON.parse(line);
			} catch {
				return;
			}
			let payload: PythonPredictionPayload;
			try {
				payload = parsePythonPrediction(value);
			} catch {
				return;
			}
			if (Object.keys(payload.predictions_by_model).length === 0) return;
			try {
				await this.onPrediction(payload);
			} catch (error) {
				this.logger.error("PYTHON", "Could not process prediction JSON", {
					error: error instanceof Error ? error.message : String(error),
				});
			}
		});
		let timeoutId: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<"timeout">((resolve) => {
			timeoutId = setTimeout(() => resolve("timeout"), PROCESS_TIMEOUT_MS);
		});
		const outcome = await Promise.race([
			child.exited.then((exitCode) => ({ exitCode, timedOut: false as const })),
			timeout.then(() => ({ exitCode: -1, timedOut: true as const })),
		]);
		if (timeoutId) clearTimeout(timeoutId);
		if (outcome.timedOut) await this.terminate(child);
		await Promise.race([
			stdoutTask,
			new Promise((resolve) => setTimeout(resolve, STREAM_DRAIN_TIMEOUT_MS)),
		]);
		if (this.child === child) this.child = null;
		return outcome;
	}

	private async terminate(child: PythonChild): Promise<void> {
		child.kill();
		const stopped = await Promise.race([
			child.exited.then(
				() => true,
				() => true,
			),
			new Promise<boolean>((resolve) =>
				setTimeout(() => resolve(false), 2_000),
			),
		]);
		if (!stopped) {
			child.kill("SIGKILL");
			await child.exited.catch(() => undefined);
		}
	}

	private async readLines(
		stream: ReadableStream<Uint8Array> | null,
		onLine: (line: string) => void | Promise<void>,
	): Promise<void> {
		if (!stream) return;
		const reader = stream.getReader();
		const decoder = new TextDecoder();
		let buffered = "";
		try {
			while (true) {
				const { value, done } = await reader.read();
				buffered += done
					? decoder.decode()
					: decoder.decode(value, { stream: true });
				const lines = buffered.split(/\r?\n/);
				buffered = lines.pop() ?? "";
				for (const line of lines) await onLine(line);
				if (done) break;
			}
			if (buffered.trim()) await onLine(buffered);
		} finally {
			reader.releaseLock();
		}
	}
}
