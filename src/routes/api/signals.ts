import { getSignalStats, getSignals } from "../../lib/db";

const PAGE_SIZE = 50;

// Not logged on purpose (the tab can poll it).
export async function handleSignalsApi(url: URL): Promise<Response> {
	const page = Math.max(0, Number(url.searchParams.get("page") ?? "0") || 0);
	const outcome = url.searchParams.get("outcome") || undefined;

	const dryRunParam = url.searchParams.get("dry_run");
	const dryRun: boolean | null =
		dryRunParam === "0" ? false : dryRunParam === "1" ? true : null;

	try {
		const { rows, total } = await getSignals(
			PAGE_SIZE,
			page * PAGE_SIZE,
			outcome,
			dryRun,
		);
		return Response.json({
			success: true,
			stats: await getSignalStats(),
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
