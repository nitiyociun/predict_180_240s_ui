import { config } from "./src/lib/config";
import { insertOrder } from "./src/lib/db";
import { log } from "./src/lib/logger";
import {
	computeDryRunAmounts,
	getActiveMarketForDryRun,
	scheduleDryRunSettlement,
} from "./src/services/dry-run";
import { placeOrder } from "./src/services/order";

const direction = Bun.argv[2]?.toUpperCase();
const amount = Bun.argv[3] ?? config.orderAmountUsdt;

if (direction !== "UP" && direction !== "DOWN") {
	console.error("Usage: bun run order <UP|DOWN> [amount]");
	process.exit(1);
}

if (!/^\d+(\.\d+)?$/.test(amount) || Number(amount) <= 0) {
	console.error("Amount must be a positive number");
	process.exit(1);
}

if (config.dryRun) {
	log("CLI", `DRY_RUN=true — simulating ${direction} order for ${amount} USDT`);

	const {
		market,
		outcome: _outcome,
		endsAt,
	} = await getActiveMarketForDryRun(direction);
	const amounts = await computeDryRunAmounts(market, amount, direction);

	const orderId = crypto.randomUUID();
	const orderHash = crypto.randomUUID();

	const recordId = insertOrder({
		event: "cli.manual",
		candle_open_ts: 0,
		snapshot_seconds: 0,
		direction,
		probability_up: 0,
		confidence: 0,
		threshold: 0,
		order_amount_usdt: amount,
		order_id: orderId,
		order_hash: orderHash,
		execution_data: { orderId, orderHash },
		dry_run: true,
		entry_price_per_share: amounts.entryPricePerShare,
		shares_bought: amounts.sharesBought,
		market_ends_at: endsAt,
	});

	scheduleDryRunSettlement(
		recordId,
		market.id,
		direction,
		amounts.sharesBought,
		market.feeRateBps,
		amount,
		endsAt,
	);

	log("CLI", "Paper trade recorded", {
		recordId,
		direction,
		amount,
		entryPricePerShare: amounts.entryPricePerShare,
		sharesBought: amounts.sharesBought,
		endsAt,
	});
} else {
	placeOrder(direction, amount).catch((err: unknown) => {
		console.error(err instanceof Error ? err.message : err);
		process.exit(1);
	});
}
