export class WindowGuard {
	private readonly activeKeys = new Set<string>();

	tryAcquire(windowKey: string): boolean {
		if (this.activeKeys.has(windowKey)) return false;
		this.activeKeys.add(windowKey);
		return true;
	}

	release(windowKey: string): void {
		this.activeKeys.delete(windowKey);
	}
}
