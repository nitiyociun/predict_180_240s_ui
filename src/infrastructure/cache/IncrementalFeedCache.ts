export interface FeedPageResult<TRow, TMeta> {
	rows: TRow[];
	total: number;
	meta: TMeta;
}

export interface FeedDataSource<TRow, TMeta> {
	getId(row: TRow): string | number;
	compareDesc(a: TRow, b: TRow): number;
	fetchInitial(limit: number): Promise<{
		rows: TRow[];
		total: number;
		meta: TMeta;
	}>;
	fetchNewer(headRow: TRow, deltaLimit: number): Promise<TRow[]>;
	fetchOlder(tailRow: TRow, limit: number): Promise<TRow[]>;
	fetchMeta(prevMeta: TMeta, hasNewRows: boolean): Promise<TMeta>;
}

interface FeedCacheEntry<TRow, TMeta> {
	items: TRow[];
	seenIds: Set<string | number>;
	total: number;
	meta: TMeta;
	dirty: boolean;
	refreshedAt: number;
}

const DEFAULT_DELTA_LIMIT = 500;
const DEFAULT_MAX_KEYS = 100;

export class IncrementalFeedCache<TRow, TMeta> {
	private readonly entries = new Map<string, FeedCacheEntry<TRow, TMeta>>();
	private readonly inFlight = new Map<
		string,
		Promise<FeedPageResult<TRow, TMeta>>
	>();

	constructor(
		private readonly maxKeys = DEFAULT_MAX_KEYS,
		private readonly deltaLimit = DEFAULT_DELTA_LIMIT,
		private readonly refreshAfterMs = Infinity,
	) {}

	async getPage(
		cacheKey: string,
		page: number,
		pageSize: number,
		source: FeedDataSource<TRow, TMeta>,
	): Promise<FeedPageResult<TRow, TMeta>> {
		const pending = this.inFlight.get(cacheKey);
		if (pending) {
			// Wait for the concurrent operation on the same key, then serve requested page.
			await pending.catch(() => {});
		}

		const task = this.loadAndSlice(cacheKey, page, pageSize, source).finally(
			() => {
				if (this.inFlight.get(cacheKey) === task) {
					this.inFlight.delete(cacheKey);
				}
			},
		);
		this.inFlight.set(cacheKey, task);
		return task;
	}

	invalidateKey(cacheKey: string): void {
		const entry = this.entries.get(cacheKey);
		if (entry) entry.dirty = true;
	}

	invalidateByPrefix(prefix: string): void {
		for (const [key, entry] of this.entries) {
			if (key.startsWith(prefix)) {
				entry.dirty = true;
			}
		}
	}

	invalidateAll(): void {
		for (const entry of this.entries.values()) {
			entry.dirty = true;
		}
	}

	clear(): void {
		this.entries.clear();
	}

	private async loadAndSlice(
		cacheKey: string,
		page: number,
		pageSize: number,
		source: FeedDataSource<TRow, TMeta>,
	): Promise<FeedPageResult<TRow, TMeta>> {
		const safePage = Math.max(0, page);
		const offset = safePage * pageSize;
		const neededEnd = offset + pageSize;

		let entry = this.entries.get(cacheKey);
		if (entry) {
			// Refresh LRU position
			this.entries.delete(cacheKey);
			this.entries.set(cacheKey, entry);
		}

		// Mutable rows can be updated by another process without a new ID.
		if (
			!entry ||
			entry.dirty ||
			entry.items.length === 0 ||
			Date.now() - entry.refreshedAt >= this.refreshAfterMs
		) {
			const initialLimit = Math.max(
				pageSize,
				neededEnd,
				entry?.items.length ?? 0,
			);
			const initial = await source.fetchInitial(initialLimit);
			const fresh = this.buildEntry(
				initial.rows,
				initial.total,
				initial.meta,
				source,
			);
			this.setEntry(cacheKey, fresh);
			return {
				rows: fresh.items.slice(offset, neededEnd),
				total: fresh.total,
				meta: fresh.meta,
			};
		}

		// Incremental head sync: only query records newer than current newest item.
		const head = entry.items[0];
		if (head) {
			const newer = await source.fetchNewer(head, this.deltaLimit);
			if (newer.length >= this.deltaLimit) {
				// Large burst: reload contiguous prefix to avoid gaps.
				const reloadLimit = Math.max(entry.items.length, neededEnd);
				const initial = await source.fetchInitial(reloadLimit);
				entry = this.buildEntry(
					initial.rows,
					initial.total,
					initial.meta,
					source,
				);
				this.setEntry(cacheKey, entry);
			} else {
				const missing: TRow[] = [];
				for (const row of newer) {
					const id = source.getId(row);
					if (!entry.seenIds.has(id)) {
						entry.seenIds.add(id);
						missing.push(row);
					}
				}
				if (missing.length > 0) {
					missing.sort(source.compareDesc);
					entry.items = [...missing, ...entry.items];
					entry.total += missing.length;
					entry.meta = await source.fetchMeta(entry.meta, true);
				} else {
					entry.meta = await source.fetchMeta(entry.meta, false);
				}
			}
		}

		// Lazy tail extension if user pages past currently cached window (or new head rows shifted pages).
		while (entry.items.length < neededEnd && entry.items.length < entry.total) {
			const tail = entry.items[entry.items.length - 1];
			if (!tail) break;
			const deficit = neededEnd - entry.items.length;
			// Request slight extra buffer to handle tie timestamps cleanly.
			const older = await source.fetchOlder(tail, deficit + 5);
			const appended: TRow[] = [];
			for (const row of older) {
				const id = source.getId(row);
				if (!entry.seenIds.has(id)) {
					entry.seenIds.add(id);
					appended.push(row);
				}
			}
			if (appended.length === 0) {
				// DB has fewer rows than cached total (e.g., pruning happened) — reconcile.
				entry.total = entry.items.length;
				break;
			}
			appended.sort(source.compareDesc);
			entry.items.push(...appended);
		}

		return {
			rows: entry.items.slice(offset, neededEnd),
			total: entry.total,
			meta: entry.meta,
		};
	}

	private buildEntry(
		rows: TRow[],
		total: number,
		meta: TMeta,
		source: FeedDataSource<TRow, TMeta>,
	): FeedCacheEntry<TRow, TMeta> {
		const seenIds = new Set<string | number>();
		const items: TRow[] = [];
		for (const row of rows) {
			const id = source.getId(row);
			if (!seenIds.has(id)) {
				seenIds.add(id);
				items.push(row);
			}
		}
		items.sort(source.compareDesc);
		return {
			items,
			seenIds,
			total,
			meta,
			dirty: false,
			refreshedAt: Date.now(),
		};
	}

	private setEntry(key: string, entry: FeedCacheEntry<TRow, TMeta>): void {
		if (this.entries.has(key)) {
			this.entries.delete(key);
		} else if (this.entries.size >= this.maxKeys) {
			const oldestKey = this.entries.keys().next().value;
			if (oldestKey !== undefined) {
				this.entries.delete(oldestKey);
			}
		}
		this.entries.set(key, entry);
	}
}
