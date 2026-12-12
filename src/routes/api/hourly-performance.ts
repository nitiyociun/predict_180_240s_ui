import { getHourlyPerformance } from "../../lib/db";

export async function handleHourlyPerformanceApi(url: URL): Promise<Response> {
	const dryRun = url.searchParams.get("mode") === "paper";

	try {
		const rows = await getHourlyPerformance(dryRun);
		return Response.json({ success: true, rows });
	} catch (err) {
		const message =
			err instanceof Error ? err.message : "Failed to load hourly performance";
		return Response.json({ success: false, error: message }, { status: 500 });
	}
}
