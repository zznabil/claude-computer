const round = value => Math.round(value * 10) / 10;
const mean = (rows, key) => rows.reduce((sum, row) => sum + (row[key] ?? 0), 0) / Math.max(1, rows.length);

export function scoreMetrics(scored) {
	const actions = scored.map(([, row]) => row);
	const correctness = mean(actions, "correctness");
	const reliability = mean(actions, "reliability");
	const portableRaw = (60 * correctness + 25 * reliability) * 100 / 85;
	const legacyParts = { correctness: 60 * correctness, reliability: 25 * reliability, speed: 15 * mean(actions, "speed") };
	const legacyRaw = Object.values(legacyParts).reduce((sum, part) => sum + part, 0);
	// A safe refusal is the required effect of the stale-ref check, so that action has no success latency.
	const speedActions = scored.filter(([name]) => name !== "stale_refs").map(([, row]) => row);
	const measuredSpeed = speedActions.filter(row => Number.isFinite(row.localSpeed));
	const localRaw = measuredSpeed.length ? 100 * mean(measuredSpeed, "localSpeed") : null;
	return {
		portable: { score: round(portableRaw), raw: portableRaw, correctness: 60 * correctness * 100 / 85, reliability: 25 * reliability * 100 / 85 },
		localSpeed: { score: localRaw === null ? null : round(localRaw), raw: localRaw, scope: "same-machine A/B only",
			measuredActions: measuredSpeed.length,
			eligibleActions: speedActions.length },
		legacy: { score: round(legacyRaw), raw: legacyRaw, parts: legacyParts },
	};
}

export const startActivity = () => ({ calls: 0, scriptedRetries: 0, harnessRestarts: 0, images: 0, pixels: 0, tokens: 0,
	requestedTakeovers: 0, fallbackTakeoverReplies: 0, reportedForegroundRetries: 0 });

export function successfulForegroundRetries(text) {
	return [...text.matchAll(/^Windows refused to bring the window forward (once|\d+ times); the retry worked\r?$/gm)]
		.reduce((sum, match) => sum + (match[1] === "once" ? 1 : Number.parseInt(match[1], 10)), 0);
}

export function recordActivity(attempt, run, foregroundChanged = null) {
	const outcome = !run || run.invalid ? "invalid" : !run.ok ? "failure" : run.expectedRefusal ? "safeRefusal"
		: attempt.scriptedRetries || attempt.harnessRestarts || attempt.fallbackTakeoverReplies || attempt.reportedForegroundRetries ? "recovered" : "firstPass";
	return { ...attempt, outcome, foregroundChanged };
}

export function summarizeActivity(runs) {
	const outcomes = { firstPass: 0, recovered: 0, safeRefusal: 0, failure: 0, invalid: 0 };
	for (const run of runs) outcomes[run.outcome]++;
	const verifiedCompletions = outcomes.firstPass + outcomes.recovered + outcomes.safeRefusal;
	const totals = Object.fromEntries(Object.keys(startActivity()).map(key => [key, runs.reduce((sum, run) => sum + run[key], 0)]));
	return { outcomes, verifiedCompletions, totals,
		perVerifiedCompletion: verifiedCompletions ? {
			mcpCalls: totals.calls / verifiedCompletions,
			scriptedRetries: totals.scriptedRetries / verifiedCompletions,
			harnessRestarts: totals.harnessRestarts / verifiedCompletions,
			reportedForegroundRetries: totals.reportedForegroundRetries / verifiedCompletions,
			serverInternalRetries: null,
			serverInternalRestarts: null,
			images: totals.images / verifiedCompletions,
			pixels: totals.pixels / verifiedCompletions,
			estimatedTokens: totals.tokens / verifiedCompletions,
		} : null,
		serverInternals: { retries: null, restarts: null },
		foregroundChanges: runs.filter(run => run.foregroundChanged === true).length,
		foregroundSamples: runs.filter(run => run.foregroundChanged !== null).length };
}
