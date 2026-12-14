import { ApplicationContainer } from "./app/ApplicationContainer";

const app = new ApplicationContainer();
await app.start();

const shutdown = async () => {
	await app.stop();
	process.exit(0);
};

process.on("SIGINT", () => {
	void shutdown();
});
process.on("SIGTERM", () => {
	void shutdown();
});
