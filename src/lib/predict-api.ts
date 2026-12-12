import { Wallet } from "ethers";
import type {
	PredictApiResponse,
	PredictMatch,
	PredictOrder,
} from "../types/predict";
import { config } from "./config";
import { log } from "./logger";

export const API =
	config.network === "mainnet"
		? "https://api.predict.fun"
		: "https://api-testnet.predict.fun";

const wallet = new Wallet(config.privateKey);

function contentHeaders(): Record<string, string> {
	return { "Content-Type": "application/json" };
}

function apiKeyHeaders(): Record<string, string> {
	if (config.network === "mainnet" && config.apiKey) {
		return { "x-api-key": config.apiKey };
	}
	return {};
}

function bearerHeaders(jwt: string): Record<string, string> {
	return { Authorization: `Bearer ${jwt}` };
}

let cachedJwt: string | null = null;
let jwtExpiresAt = 0;

export async function getJwt(): Promise<string> {
	if (cachedJwt && Date.now() < jwtExpiresAt) return cachedJwt;

	log("AUTH", `Refreshing JWT [network=${config.network}]`);

	const msgRes = await fetch(`${API}/v1/auth/message`, {
		headers: { ...contentHeaders(), ...apiKeyHeaders() },
	});

	if (!msgRes.ok) {
		const body = await msgRes.text();
		throw new Error(`auth/message failed [${msgRes.status}]: ${body}`);
	}

	const msgJson = (await msgRes.json()) as PredictApiResponse<{
		message: string;
	}>;
	const message = msgJson.data.message;
	const signature = await wallet.signMessage(message);

	log("AUTH", "Message signed, requesting JWT");

	const authRes = await fetch(`${API}/v1/auth`, {
		method: "POST",
		headers: { ...contentHeaders(), ...apiKeyHeaders() },
		body: JSON.stringify({ signer: wallet.address, message, signature }),
	});

	if (!authRes.ok) {
		const body = await authRes.text();
		throw new Error(`auth failed [${authRes.status}]: ${body}`);
	}

	const authJson = (await authRes.json()) as PredictApiResponse<{
		token: string;
	}>;

	if (!authJson.data?.token) {
		throw new Error(`auth response missing token: ${JSON.stringify(authJson)}`);
	}

	cachedJwt = authJson.data.token;
	jwtExpiresAt = Date.now() + 20 * 60 * 1000;

	log("AUTH", "JWT obtained successfully");

	return cachedJwt;
}

export async function authedGet<T>(
	path: string,
	params?: Record<string, string>,
): Promise<{ data: T; cursor?: string }> {
	const jwt = await getJwt();
	const url = new URL(`${API}/v1${path}`);

	if (params) {
		for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	}

	const res = await fetch(url.toString(), {
		headers: { ...contentHeaders(), ...apiKeyHeaders(), ...bearerHeaders(jwt) },
	});

	const json = (await res.json()) as PredictApiResponse<T>;

	if (!res.ok || json.success === false) {
		throw new Error(
			`[${res.status}] ${json.error ?? "unknown"}: ${json.message ?? JSON.stringify(json)}`,
		);
	}

	return { data: json.data, cursor: json.cursor };
}

export async function authedPost<T>(path: string, body: unknown): Promise<T> {
	const jwt = await getJwt();

	const res = await fetch(`${API}/v1${path}`, {
		method: "POST",
		headers: { ...contentHeaders(), ...apiKeyHeaders(), ...bearerHeaders(jwt) },
		body: JSON.stringify(body),
	});

	const json = (await res.json()) as PredictApiResponse<T>;

	if (!res.ok || json.success === false) {
		throw new Error(
			`[${res.status}] ${json.error ?? "unknown"}: ${json.message ?? JSON.stringify(json)}`,
		);
	}

	return json.data;
}

export async function fetchOrders(
	status: "OPEN" | "FILLED",
	cursor?: string,
): Promise<{ data: PredictOrder[]; cursor?: string }> {
	return authedGet<PredictOrder[]>("/orders", {
		status,
		first: "50",
		...(cursor ? { after: cursor } : {}),
	});
}

export async function fetchMatches(
	cursor?: string,
): Promise<{ data: PredictMatch[]; cursor?: string }> {
	return authedGet<PredictMatch[]>("/orders/matches", {
		signerAddress: wallet.address,
		first: "50",
		...(cursor ? { after: cursor } : {}),
	});
}

export async function fetchOrderByHash(hash: string): Promise<PredictOrder> {
	const { data } = await authedGet<PredictOrder>(`/orders/${hash}`);
	return data;
}
