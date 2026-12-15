export class BearerAuth {
	constructor(private readonly expectedToken: string) {}

	get isConfigured(): boolean {
		return this.expectedToken.trim().length > 0;
	}

	extractBearer(req: Request): string | null {
		const header = req.headers.get("Authorization") ?? "";
		const [scheme, token] = header.split(" ");
		return scheme === "Bearer" && token ? token : null;
	}

	isAuthorized(req: Request): boolean {
		return this.isConfigured && this.extractBearer(req) === this.expectedToken;
	}
}
