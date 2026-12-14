import type { AppLogger } from "../../infrastructure/logging/AppLogger";

export class HomeController {
	private htmlCache: string | null = null;

	constructor(private readonly logger: AppLogger) {}

	async handle(): Promise<Response> {
		if (this.htmlCache === null) {
			this.htmlCache = await Bun.file("public/dashboard.html").text();
		}
		this.logger.log("GET /", "Dashboard requested");
		return new Response(this.htmlCache, {
			headers: { "Content-Type": "text/html; charset=utf-8" },
		});
	}
}
