import { ApplicationContainer } from "./app/ApplicationContainer";
import { WorkerProcessLock } from "./infrastructure/process/WorkerProcessLock";

const workerLock = new WorkerProcessLock();
if (!(await workerLock.acquire())) {
	console.error(
		"[WORKER] Another worker is already running for this project; refusing to start a duplicate.",
	);
	process.exit(1);
}

let app: ApplicationContainer | undefined;
try {
	app = new ApplicationContainer();
	await app.startWorker();
} catch (error) {
	await app?.stop().catch(() => undefined);
	await workerLock.release();
	throw error;
}

let stopping = false;
const shutdown = async () => {
	if (stopping) return;
	stopping = true;
	try {
		await app?.stop();
	} finally {
		await workerLock.release();
		process.exit(0);
	}
};

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
