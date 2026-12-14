import { ApplicationContainer } from "./src/app/ApplicationContainer";
import { TradingIdentity } from "./src/domain/TradingIdentity";
import type { Direction } from "./src/domain/types";

const direction = Bun.argv[2]?.toUpperCase() as Direction | undefined;
const app = new ApplicationContainer();
const amount = Bun.argv[3] ?? String(app.config.orderAmountMinUsdt);

if (direction !== "UP" && direction !== "DOWN") {
	console.error("Usage: bun run order <UP|DOWN> [amount]");
	process.exit(1);
}

if (!/^\d+(\.\d+)?$/.test(amount) || Number(amount) <= 0) {
	console.error("Amount must be a positive number");
	process.exit(1);
}

const mode = TradingIdentity.modeFromDryRun(app.config.dryRun);
const executor = app.executors.forMode(mode);

app.logger.log(
	"CLI",
	`${app.config.dryRun ? "DRY_RUN=true — simulating" : "Placing"} ${direction} order for ${amount} USDT`,
);

try {
	const result = await executor.executeBuy({ direction, amount });

	const recordId = await app.orderRepo.insertOrder({
		event: "cli.manual",
		candle_open_ts: 0,
		snapshot_seconds: 0,
		direction,
		probability_up: 0,
		confidence: 0,
		threshold: 0,
		order_amount_usdt: amount,
		order_id: result.orderId,
		order_hash: result.orderHash,
		execution_data: { orderId: result.orderId, orderHash: result.orderHash },
		dry_run: result.dryRun,
		entry_price_per_share: result.entryPricePerShare,
		shares_bought: result.sharesBought,
		market_ends_at: result.endsAt,
		market_id: String(result.marketId),
		fee_usdt: result.feeUsdt.toFixed(6),
	});

	app.settlementService.schedule({
		recordId,
		candleOpenTs: 0,
		dryRun: result.dryRun,
		orderHash: result.orderHash,
		marketId: result.marketId,
		direction,
		sharesBought: result.sharesBought,
		feeUsdt: result.feeUsdt,
		feeRateBps: result.context.feeRateBps,
		expectedPrice: Number(result.entryPricePerShare) / 1e18,
		amountUsdt: amount,
		endsAt: result.endsAt,
	});

	app.logger.log("CLI", "Order recorded", {
		recordId,
		direction,
		amount,
		dryRun: result.dryRun,
		entryPricePerShare: result.entryPricePerShare,
		sharesBought: result.sharesBought,
		endsAt: result.endsAt,
	});
} catch (err: unknown) {
	console.error(err instanceof Error ? err.message : err);
	await app.db.close();
	process.exit(1);
}
