import { log } from "../lib/logger";

const html = await Bun.file("public/dashboard.html").text();

export function handleHome(): Response {
	log("GET /", "Dashboard requested");
	return new Response(html, {
		headers: { "Content-Type": "text/html; charset=utf-8" },
	});
}
