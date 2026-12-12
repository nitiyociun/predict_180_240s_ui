import { log } from "../../lib/logger";
import { fetchMatches } from "../../lib/predict-api";

export async function handlePredictMatches(url: URL): Promise<Response> {
	const cursor = url.searchParams.get("cursor") ?? undefined;

	log("GET /api/predict-matches", "Fetching matches");

	try {
		const result = await fetchMatches(cursor);
		return Response.json({ success: true, ...result });
	} catch (err) {
		const message =
			err instanceof Error
				? err.message
				: "Failed to fetch Predict.fun matches";
		log("GET /api/predict-matches", "Error", { error: message });
		return Response.json({ success: false, error: message }, { status: 502 });
	}
}
