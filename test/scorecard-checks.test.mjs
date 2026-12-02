import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyAxLookup, failureAfterObservation, ownNewWindow, seededTitle, windowListing } from "./scorecard-checks.mjs";
import { recordActivity, scoreMetrics, startActivity, summarizeActivity } from "./scorecard-metrics.mjs";

const win = (id, title = "Calculator") => ({ id, pid: 123, title, app: "Calculator" });
const reply = windows => ({ text: JSON.stringify(windows) });

test("scorecard distinguishes a failed or truncated listing from an empty listing", () => {
	assert.throws(() => windowListing({ isError: true, text: "[]" }, 500), /listing failed/);
	assert.throws(() => windowListing({ text: "not JSON" }, 500), /listing failed/);
	assert.throws(() => windowListing(reply([win("1")]), 1), /incomplete/);
	assert.throws(() => windowListing(reply([win("1"), win("1")]), 500), /incomplete/);
	assert.deepEqual(windowListing(reply([]), 500), []);
});

test("scorecard never binds a borrowed or ambiguous scratch HWND", () => {
	const desktop = win("1", "Existing desktop app");
	const scratch = win("2");
	const calculator = w => w.title === "Calculator";
	assert.equal(ownNewWindow([], [scratch], calculator), undefined);
	assert.equal(ownNewWindow([desktop, scratch], [scratch], calculator), undefined);
	assert.throws(() => ownNewWindow([desktop], [scratch, win("3")], calculator), /ambiguous/);
	assert.equal(ownNewWindow([desktop], [desktop, scratch], calculator), scratch);
});

test("scorecard keeps failures after dispatch in the score and overwrites a premature pass", () => {
	const note = "browser observer disconnected";
	assert.deepEqual(failureAfterObservation({ note, calls: 0 }), { invalid: true, note });
	assert.deepEqual(failureAfterObservation({ note, calls: 1 }), { invalid: false, ok: false, postActionFailure: true, note });
	assert.deepEqual(failureAfterObservation({ note, calls: 1, prior: { ok: true, ms: 5 } }),
		{ invalid: false, ok: false, postActionFailure: true, ms: 5, note });
});

test("scorecard validates an AX ref against the full seeded title and reports lookup errors separately", () => {
	const expected = { ref: "e12", role: "checkbox", title: seededTitle(2) };
	assert.equal(classifyAxLookup({}, { ...expected }, expected), "resolved");
	assert.equal(classifyAxLookup({}, { ...expected, title: expected.title.slice(0, 80) + "…" }, expected), "mismatch");
	assert.equal(classifyAxLookup({}, { ...expected, ref: "e13" }, expected), "mismatch");
	assert.equal(classifyAxLookup({}, { ...expected, role: "button" }, expected), "mismatch");
	assert.equal(classifyAxLookup({ isError: true }, null, expected), "lookupError");
});

test("portable scoring ignores latency and fast failed actions earn only legacy speed credit", () => {
	const pass = { correctness: 1, reliability: 1, speed: 1, localSpeed: 1 };
	const slowPass = { ...pass, speed: 0.25, localSpeed: 0.25 };
	const fastFailure = { correctness: 0, reliability: 1, speed: 1, localSpeed: null };
	const scoped = row => scoreMetrics([["action", row]]);
	assert.equal(scoped(pass).portable.raw, scoped(slowPass).portable.raw);
	assert.equal(scoped(fastFailure).legacy.parts.speed, 15);
	assert.equal(scoped(fastFailure).localSpeed.score, 0);
	assert.equal(scoped(fastFailure).localSpeed.measuredActions, 0);
	assert.equal(scoreMetrics([["stale_refs", slowPass]]).localSpeed.score, null);
});

test("completion cost includes failed attempts, keeps safe refusals separate, and is null with zero completions", () => {
	const log = startActivity();
	const failed = recordActivity({ ...log, calls: 1, tokens: 20 }, { ok: false });
	assert.equal(summarizeActivity([failed]).perVerifiedCompletion, null);
	const report = summarizeActivity([
		failed,
		recordActivity({ ...log, calls: 3, scriptedRetries: 1, harnessRestarts: 1, images: 1, pixels: 10, tokens: 40 }, { ok: true }),
		recordActivity({ ...log, calls: 1, tokens: 10 }, { ok: true, expectedRefusal: true }),
		recordActivity(log, { invalid: true }),
	]);
	assert.deepEqual(report.outcomes, { firstPass: 0, recovered: 1, safeRefusal: 1, failure: 1, invalid: 1 });
	assert.equal(report.perVerifiedCompletion.mcpCalls, 2.5);
	assert.equal(report.perVerifiedCompletion.images, 0.5);
	assert.equal(report.perVerifiedCompletion.pixels, 5);
	assert.equal(report.perVerifiedCompletion.estimatedTokens, 35);
	assert.equal(report.perVerifiedCompletion.scriptedRetries, 0.5);
	assert.equal(report.perVerifiedCompletion.harnessRestarts, 0.5);
	assert.equal(report.perVerifiedCompletion.serverInternalRetries, null);
});
