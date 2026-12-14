import type { ApiCacheService } from "../../infrastructure/cache/ApiCacheService";

const PAGE_SIZE = 50;

export class SignalsController {
	constructor(private readonly cache: ApiCacheService) {}

	async handle(url: URL): Promise<Response> {
		const page = Math.max(0, Number(url.searchParams.get("page") ?? "0") || 0);
		const outcome = url.searchParams.get("outcome") || undefined;
		const symbol = url.searchParams.get("symbol") || undefined;
		const strategy = url.searchParams.get("strategy") || undefined;

		const dryRunParam = url.searchParams.get("dry_run");
		const dryRun: boolean | null =
			dryRunParam === "0" ? false : dryRunParam === "1" ? true : null;

		try {
			const { rows, total, meta } = await this.cache.getSignalsPage({
				page,
				pageSize: PAGE_SIZE,
				outcome,
				dryRun,
				symbol,
				strategy,
			});
			return Response.json({
				success: true,
				stats: meta,
				signals: rows,
				pagination: {
					page,
					limit: PAGE_SIZE,
					total,
					pages: Math.ceil(total / PAGE_SIZE),
				},
			});
		} catch (err) {
			const message =
				err instanceof Error ? err.message : "Failed to load signals";
			return Response.json({ success: false, error: message }, { status: 500 });
		}
	}
}
