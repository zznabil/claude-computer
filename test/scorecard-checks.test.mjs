import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyAxLookup, earlyKeyRelease, failureAfterObservation, matchesObservedCell, sameAxRows, seededAxRows, seededTitle, windowListing } from "./scorecard-checks.mjs";
import { recordActivity, scoreMetrics, startActivity, successfulForegroundRetries, summarizeActivity } from "./scorecard-metrics.mjs";
import { scorecardV2 } from "./scorecard-v2.mjs";

const win = (id, title = "Calculator") => ({ id, pid: 123, title, app: "Calculator" });
const reply = windows => ({ text: JSON.stringify(windows) });

test("scorecard distinguishes a failed or truncated listing from an empty listing", () => {
	assert.throws(() => windowListing({ isError: true, text: "[]" }, 500), /listing failed/);
	assert.throws(() => windowListing({ text: "not JSON" }, 500), /listing failed/);
	assert.throws(() => windowListing(reply([win("1")]), 1), /incomplete/);
	assert.throws(() => windowListing(reply([win("1"), win("1")]), 500), /incomplete/);
	assert.deepEqual(windowListing(reply([]), 500), []);
});

function fixtureCase(foreign = "") {
	const events = [];
	const records = [];
	let title, opened, switched;
	const calc = { id: "1", pid: 91, title: "Calculator", app: "Application Frame Host" };
	const client = async (name, args) => {
		events.push([name, args]);
		if (name === "element_press" && args.ref === "e1") opened = true;
		let nodes = [];
		if (name === "ax_find" && args.target === "2") nodes = [{ ref: "e1", role: "button" }];
		if (name === "ax_find" && args.target === "3" && args.title === "File name:") nodes = [{ ref: "e2", role: "textfield" }];
		if (name === "ax_find" && args.target === "3" && args.title === "Save") {
			switched = true;
			nodes = [{ ref: "e3", role: "button" }];
		}
		return { text: JSON.stringify(nodes), ms: 1 };
	};
	const { actions } = scorecardV2({ ob: { call: client }, call: client, parse: result => JSON.parse(result.text), dir: "scratch",
		wait: probe => probe(), record: (...row) => records.push(row), detail() {}, rootOwner: () => "2",
		spawnProcess: (exe, args) => {
			title = args[args.indexOf("-Title") + 1];
			events.push(["launch", exe]);
			return { pid: 20, exitCode: null, signalCode: null, on() {} };
		},
		stopProcess: pid => events.push(["stop", pid]),
		windows: async () => {
			events.push(["list"]);
			if (!title) return [calc, { ...calc, id: "8", pid: 92 }]; // concurrent broker activation
			if (foreign === "basename") return [{ id: "2", pid: 91, title, app: "Notepad", path: `C:/user/${title}.txt` }];
			const form = { id: "2", pid: 20, title, app: "PowerShell" };
			const dialog = { id: "3", pid: switched ? 91 : 20, title: `${title} Save As`, app: switched ? "Notepad" : "PowerShell" };
			return opened ? [form, dialog] : [form];
		},
	});
	return { actions, events, records };
}

test("concurrent Calculator activation never launches, presses or closes a user window", async () => {
	const { actions, events, records } = fixtureCase();
	await actions.appcontainer();
	assert.deepEqual(events, []);
	assert.equal(records[0][2].setup, false);
	assert.match(records[0][2].note, /ownership unprovable/);
});

test("matching-basename user tab cannot arm Save As or cleanup", async () => {
	const { actions, events, records } = fixtureCase("basename");
	await actions.save_as();
	assert.equal(records[0][2].setup, false);
	assert.deepEqual(events, [["launch", "powershell.exe"], ["list"], ["stop", 20]]);
});

test("a user tab switch before Save cannot submit or clean up the foreign dialog", async () => {
	const { actions, events } = fixtureCase("switch");
	await assert.rejects(actions.save_as(), /owned Save As dialog changed before Save/);
	assert.deepEqual(events.filter(([name]) => name === "element_press" || name === "stop"), [["element_press", { ref: "e1" }], ["stop", 20]]);
	assert.deepEqual(events.filter(([name]) => name === "element_set_value").map(([, args]) => args.ref), ["e2"]);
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
	assert.equal(scoped(fastFailure).localSpeed.score, null);
	assert.equal(scoped(fastFailure).localSpeed.measuredActions, 0);
	assert.equal(scoreMetrics([["pass", pass], ["fail", fastFailure]]).localSpeed.score, 100);
	assert.equal(scoreMetrics([["stale_refs", slowPass]]).localSpeed.score, null);
});

test("successful internal foreground retries mark verified effects as recovered", () => {
	const reportedForegroundRetries = successfulForegroundRetries("sent\nWindows refused to bring the window forward 2 times; the retry worked\nVerify the effect");
	assert.equal(reportedForegroundRetries, 2);
	assert.equal(recordActivity({ ...startActivity(), reportedForegroundRetries }, { ok: true }).outcome, "recovered");
});

test("recovery and diagnostic gates require observer cell, text rows and early key-up", () => {
	const cell = { role: "cell", title: "H3", value: "Bold" };
	assert.equal(matchesObservedCell([], cell), false);
	assert.equal(matchesObservedCell([{ ...cell, title: "H2" }], cell), false);
	assert.equal(matchesObservedCell([{ ...cell, ref: "e8" }], cell), true);
	const row = '- checkbox "Calibration row 1 with label" [ref=e1]';
	const expected = seededAxRows([row]);
	assert.equal(sameAxRows(expected, seededAxRows([row.replace("e1", "e8")])), true);
	assert.equal(sameAxRows(expected, seededAxRows([row.replace("label", "wrong")])), false);
	assert.equal(earlyKeyRelease("down 700\nup 1200", 5000), true);
	assert.equal(earlyKeyRelease("down 700\nup 5700", 5000), false);
	assert.equal(earlyKeyRelease("down 700", 5000), false);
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
