export function extractBearer(req: Request): string | null {
	const header = req.headers.get("Authorization") ?? "";
	const [scheme, token] = header.split(" ");
	return scheme === "Bearer" && token ? token : null;
}
