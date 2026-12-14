export interface UTBotOptions {
	keyValue?: number;
	atrPeriod?: number;
}

export interface Bar {
	high: number;
	low: number;
	close: number;
}

interface UTBotState {
	prevClose: number | null;
	atr: number | null;
	stop: number;
	src: number;
	pos: number;
}

export interface UTBotResult {
	tr: number;
	atr: number;
	stop: number;
	src: number;
	pos: number;
	buy: boolean;
	sell: boolean;
}

export class UtBotCalculator {
	readonly a: number;
	readonly n: number;
	private readonly alpha: number;
	s: UTBotState;

	constructor({ keyValue = 1, atrPeriod = 10 }: UTBotOptions = {}) {
		this.a = keyValue;
		this.n = atrPeriod;
		this.alpha = 1 / atrPeriod;
		this.s = { prevClose: null, atr: null, stop: 0, src: 0, pos: 0 };
	}

	evaluate(bar: Bar): UTBotResult {
		const s = this.s;

		const tr =
			s.prevClose === null
				? bar.high - bar.low
				: Math.max(
						bar.high - bar.low,
						Math.abs(bar.high - s.prevClose),
						Math.abs(bar.low - s.prevClose),
					);

		const atr = s.atr === null ? tr : s.atr + this.alpha * (tr - s.atr);
		const nLoss = this.a * atr;
		const src = bar.close;
		const ps = s.stop;
		const pSrc = s.src;

		let stop: number;
		if (src > ps && pSrc > ps) stop = Math.max(ps, src - nLoss);
		else if (src < ps && pSrc < ps) stop = Math.min(ps, src + nLoss);
		else if (src > ps) stop = src - nLoss;
		else stop = src + nLoss;

		const pos = pSrc < ps && src > ps ? 1 : pSrc > ps && src < ps ? -1 : s.pos;

		const buy = src > stop && pSrc <= ps;
		const sell = src < stop && ps <= pSrc;

		return { tr, atr, stop, src, pos, buy, sell };
	}

	commit(bar: Bar): UTBotResult {
		const r = this.evaluate(bar);
		this.s = {
			prevClose: bar.close,
			atr: r.atr,
			stop: r.stop,
			src: r.src,
			pos: r.pos,
		};
		return r;
	}
}
