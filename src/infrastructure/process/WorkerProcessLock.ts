import { createHash } from "node:crypto";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

function processIsRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

function delay(ms: number): Promise<void> {
	return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

export class WorkerProcessLock {
	private readonly path = join(
		tmpdir(),
		`predict_fun_pulse-${createHash("sha256")
			.update(resolve(process.cwd()))
			.digest("hex")
			.slice(0, 16)}.worker.lock`,
	);
	private acquired = false;

	async acquire(): Promise<boolean> {
		for (let attempt = 0; attempt < 10; attempt++) {
			try {
				await writeFile(this.path, `${process.pid}\n`, {
					flag: "wx",
					mode: 0o600,
				});
				this.acquired = true;
				return true;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			}

			let content: string;
			try {
				content = await readFile(this.path, "utf8");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
				throw error;
			}
			const pid = Number(content.trim());
			if (!Number.isSafeInteger(pid) || pid <= 0) {
				await delay(50);
				continue;
			}
			if (processIsRunning(pid)) return false;
			try {
				await unlink(this.path);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
		}

		throw new Error("Could not acquire worker lock after repeated attempts");
	}

	async release(): Promise<void> {
		if (!this.acquired) return;
		this.acquired = false;
		try {
			const ownerPid = Number((await readFile(this.path, "utf8")).trim());
			if (ownerPid === process.pid) await unlink(this.path);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
}
