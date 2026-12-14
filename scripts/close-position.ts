// Standalone CLI to exercise the sell path (dry-run or live) for a single position.
// Usage: bun run close <UP|DOWN> <marketId> [shares]
import { ApplicationContainer } from "../src/app/ApplicationContainer";
import type { Direction } from "../src/domain/types";

const direction = Bun.argv[2]?.toUpperCase() as Direction | undefined;
const marketId = Bun.argv[3];
const shares = Bun.argv[4] ?? "1";

if ((direction !== "UP" && direction !== "DOWN") || !marketId) {
	console.error("Usage: bun run close <UP|DOWN> <marketId> [shares]");
	process.exit(1);
}

if (!/^\d+(\.\d+)?$/.test(shares) || Number(shares) <= 0) {
	console.error("Shares must be a positive number");
	process.exit(1);
}

const app = new ApplicationContainer();
app.logger.log("CLI", `Closing ${direction} position on market ${marketId}`, {
	dryRun: app.config.dryRun,
	shares,
});

app.exitMonitorService
	.closeWithRetry({
		recordId: `cli-${crypto.randomUUID()}`,
		dryRun: app.config.dryRun,
		direction,
		sharesBought: shares,
		marketId,
		candleOpenTs: 0,
	})
	.then(async (res) => {
		app.logger.log("CLI", "Close completed", res);
		await app.db.close();
		process.exit(0);
	})
	.catch(async (err: unknown) => {
		console.error(
			"[CLI] Close failed:",
			err instanceof Error ? err.message : err,
		);
		await app.db.close();
		process.exit(1);
	});
