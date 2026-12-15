import { Wallet } from "ethers";
import type { AppConfig } from "../../config/AppConfig";
import type {
	PredictApiResponse,
	PredictMatch,
	PredictOrder,
} from "../../domain/types";
import type { AppLogger } from "../logging/AppLogger";

export class PredictApiClient {
	readonly baseUrl: string;
	private readonly signingWallet: Wallet | null;
	private cachedJwt: string | null = null;
	private jwtExpiresAt = 0;

	get wallet(): Wallet {
		if (!this.signingWallet) {
			throw new Error(
				"WALLET_PRIVATE_KEY is not configured; authenticated Predict API operations are disabled.",
			);
		}
		return this.signingWallet;
	}

	constructor(
		private readonly config: AppConfig,
		private readonly logger: AppLogger,
	) {
		this.baseUrl =
			config.network === "mainnet"
				? "https://api.predict.fun"
				: "https://api-testnet.predict.fun";
		this.signingWallet = config.privateKey
			? new Wallet(config.privateKey)
			: null;
	}

	private contentHeaders(): Record<string, string> {
		return { "Content-Type": "application/json" };
	}

	private apiKeyHeaders(): Record<string, string> {
		if (this.config.network === "mainnet" && this.config.apiKey) {
			return { "x-api-key": this.config.apiKey };
		}
		return {};
	}

	private bearerHeaders(jwt: string): Record<string, string> {
		return { Authorization: `Bearer ${jwt}` };
	}

	async getJwt(): Promise<string> {
		if (this.config.network === "mainnet" && !this.config.apiKey) {
			throw new Error(
				"PREDICT_API_KEY is not configured; mainnet Predict API operations are disabled.",
			);
		}
		if (!this.signingWallet) {
			throw new Error(
				"WALLET_PRIVATE_KEY is not configured; authenticated Predict API operations are disabled.",
			);
		}
		if (this.cachedJwt && Date.now() < this.jwtExpiresAt) {
			return this.cachedJwt;
		}

		this.logger.log("AUTH", `Refreshing JWT [network=${this.config.network}]`);

		const msgRes = await fetch(`${this.baseUrl}/v1/auth/message`, {
			headers: { ...this.contentHeaders(), ...this.apiKeyHeaders() },
		});

		if (!msgRes.ok) {
			const body = await msgRes.text();
			throw new Error(`auth/message failed [${msgRes.status}]: ${body}`);
		}

		const msgJson = (await msgRes.json()) as PredictApiResponse<{
			message: string;
		}>;
		const message = msgJson.data.message;
		const signature = await this.wallet.signMessage(message);

		this.logger.log("AUTH", "Message signed, requesting JWT");

		const authRes = await fetch(`${this.baseUrl}/v1/auth`, {
			method: "POST",
			headers: { ...this.contentHeaders(), ...this.apiKeyHeaders() },
			body: JSON.stringify({
				signer: this.wallet.address,
				message,
				signature,
			}),
		});

		if (!authRes.ok) {
			const body = await authRes.text();
			throw new Error(`auth failed [${authRes.status}]: ${body}`);
		}

		const authJson = (await authRes.json()) as PredictApiResponse<{
			token: string;
		}>;

		if (!authJson.data?.token) {
			throw new Error(
				`auth response missing token: ${JSON.stringify(authJson)}`,
			);
		}

		this.cachedJwt = authJson.data.token;
		this.jwtExpiresAt = Date.now() + 20 * 60 * 1000;

		this.logger.log("AUTH", "JWT obtained successfully");

		return this.cachedJwt;
	}

	async authedGet<T>(
		path: string,
		params?: Record<string, string>,
	): Promise<{ data: T; cursor?: string }> {
		const jwt = await this.getJwt();
		const url = new URL(`${this.baseUrl}/v1${path}`);

		if (params) {
			for (const [k, v] of Object.entries(params)) {
				url.searchParams.set(k, v);
			}
		}

		const res = await fetch(url.toString(), {
			headers: {
				...this.contentHeaders(),
				...this.apiKeyHeaders(),
				...this.bearerHeaders(jwt),
			},
		});

		const json = (await res.json()) as PredictApiResponse<T>;

		if (!res.ok || json.success === false) {
			throw new Error(
				`[${res.status}] ${json.error ?? "unknown"}: ${json.message ?? JSON.stringify(json)}`,
			);
		}

		return { data: json.data, cursor: json.cursor };
	}

	async authedPost<T>(path: string, body: unknown): Promise<T> {
		const jwt = await this.getJwt();

		const res = await fetch(`${this.baseUrl}/v1${path}`, {
			method: "POST",
			headers: {
				...this.contentHeaders(),
				...this.apiKeyHeaders(),
				...this.bearerHeaders(jwt),
			},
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

	async fetchOrders(
		status: "OPEN" | "FILLED",
		cursor?: string,
	): Promise<{ data: PredictOrder[]; cursor?: string }> {
		return this.authedGet<PredictOrder[]>("/orders", {
			status,
			first: "50",
			...(cursor ? { after: cursor } : {}),
		});
	}

	async fetchMatches(
		cursor?: string,
	): Promise<{ data: PredictMatch[]; cursor?: string }> {
		return this.authedGet<PredictMatch[]>("/orders/matches", {
			signerAddress: this.wallet.address,
			first: "50",
			...(cursor ? { after: cursor } : {}),
		});
	}

	async fetchOrderByHash(hash: string): Promise<PredictOrder> {
		const { data } = await this.authedGet<PredictOrder>(`/orders/${hash}`);
		return data;
	}
}
