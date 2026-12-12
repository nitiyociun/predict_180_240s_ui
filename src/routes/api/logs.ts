import { getLogs, getLogTags } from "../../lib/db";

const PAGE_SIZE = 100;

export async function handleLogsApi(url: URL): Promise<Response> {
	const page = Math.max(0, Number(url.searchParams.get("page") ?? "0") || 0);
	const tag = url.searchParams.get("tag") || undefined;
	const search = url.searchParams.get("q")?.trim() || undefined;
	const ref = url.searchParams.get("ref") || undefined;

	const dryRunParam = url.searchParams.get("dry_run");
	const dryRun: boolean | null =
		dryRunParam === "0" ? false : dryRunParam === "1" ? true : null;

	try {
		const { rows, total } = await getLogs(
			PAGE_SIZE,
			page * PAGE_SIZE,
			tag,
			search,
			ref,
			dryRun,
		);
		return Response.json({
			success: true,
			logs: rows,
			tags: await getLogTags(),
			pagination: {
				page,
				limit: PAGE_SIZE,
				total,
				pages: Math.ceil(total / PAGE_SIZE),
			},
		});
	} catch (err) {
		const message = err instanceof Error ? err.message : "Failed to load logs";
		return Response.json({ success: false, error: message }, { status: 500 });
	}
}
