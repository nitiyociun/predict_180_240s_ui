import type { DecisionResearchPrediction } from "../domain/types";

export interface ResearchQuote {
	cost: number;
	netShares: number;
	availableCost: number;
	ageMs: number;
}

export function evaluateDecisionResearch(
	d: DecisionResearchPrediction,
	quote: ResearchQuote | null,
	minConfidence: number,
	maxLoss: number,
) {
	const noTrade = (reason: string) => ({ action: "NO_TRADE", reason });
	if (
		![
			d.probability_up,
			d.reversal_probability,
			d.threshold,
			minConfidence,
			maxLoss,
		].every(Number.isFinite) ||
		d.probability_up < 0 ||
		d.probability_up > 1 ||
		d.reversal_probability < 0 ||
		d.reversal_probability > 1 ||
		minConfidence < 0.5 ||
		minConfidence > 1 ||
		maxLoss <= 0
	)
		return noTrade("invalid_inputs");
	const reversalUp =
		d.current_direction === "UP"
			? 1 - d.reversal_probability
			: d.reversal_probability;
	if (Math.abs(d.probability_up - reversalUp) > 0.2)
		return noTrade("model_disagreement");
	const confidence = Math.max(d.probability_up, 1 - d.probability_up);
	if (confidence < Math.max(minConfidence, d.threshold))
		return noTrade("low_confidence");
	if (
		!quote ||
		![quote.cost, quote.netShares, quote.availableCost, quote.ageMs].every(
			Number.isFinite,
		) ||
		quote.cost <= 0 ||
		quote.cost > maxLoss ||
		quote.netShares <= 0 ||
		quote.availableCost < quote.cost ||
		quote.ageMs < 0 ||
		quote.ageMs > 1000
	)
		return noTrade("invalid_or_unavailable_quote");
	const expectedReturn =
		(Math.max(0, confidence - 0.03) * quote.netShares) / quote.cost - 1;
	const winProfit = quote.netShares / quote.cost - 1;
	if (expectedReturn < 0.03 || winProfit < 0.05)
		return noTrade("insufficient_payout_or_return");
	return {
		action: d.probability_up >= 0.5 ? "UP" : "DOWN",
		reason: "pass",
		expectedReturn,
		winProfit,
	};
}
