export class BearerAuth {
	constructor(private readonly expectedToken: string) {}

	extractBearer(req: Request): string | null {
		const header = req.headers.get("Authorization") ?? "";
		const [scheme, token] = header.split(" ");
		return scheme === "Bearer" && token ? token : null;
	}

	isAuthorized(req: Request): boolean {
		return this.extractBearer(req) === this.expectedToken;
	}
}
