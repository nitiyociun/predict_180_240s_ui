import type { AppLogger } from "../../infrastructure/logging/AppLogger";

export class HomeController {
	constructor(private readonly logger: AppLogger) {}

	async handle(): Promise<Response> {
		const html = await Bun.file("public/dashboard.html").text();
		this.logger.log("GET /", "Dashboard requested");
		return new Response(html, {
			headers: { "Content-Type": "text/html; charset=utf-8" },
		});
	}
}
