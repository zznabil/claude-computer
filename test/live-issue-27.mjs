// Windows live check. Only a newly opened Calculator receives input.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { startServer, textOf } from "./client.mjs";

if (process.platform !== "win32") {
	console.log("SKIP: requires Windows Calculator");
	process.exit(2);
}

const server = startServer();
const call = async (tool, args) => {
	const reply = await server.call(tool, args);
	assert.equal(reply.isError, undefined, `${tool}: ${textOf(reply)}`);
	return textOf(reply);
};
const read = async (tool, args) => JSON.parse(await call(tool, args));
const calculators = (wait = 0) => read("list_windows", { title: "Calculator", wait });
const find = async (target, title) => {
	const [button] = await read("ax_find", { target, title, role: "button", exact: true, limit: 1 });
	assert(button?.ref, `The Calculator ${title} button is unavailable`);
	return button;
};
const displayValue = async target => {
	const tree = await call("ax_tree", { target });
	const value = /^\s*- statictext "Display is ([^"\r\n]+)"/im.exec(tree)?.[1];
	assert(value !== undefined, "The Calculator display value is unavailable through AX");
	return value;
};
let scratch;

try {
	await server.init();
	const existing = new Set((await calculators()).map(window => window.id));
	await promisify(execFile)("calc.exe", [], { windowsHide: true });
	for (let attempt = 0; attempt < 20 && !scratch; attempt++) {
		scratch = (await calculators(500)).find(window => !existing.has(window.id) && /^Calculator$/i.test(window.title));
		if (!scratch) await sleep(250);
	}
	assert(scratch, "Calculator did not open a new scratch window");
	const { id: target } = scratch;
	const seven = await find(target, "Seven");
	// UI Automation on ApplicationFrameWindow requires the window to have focus.
	await call("element_focus", { ref: seven.ref });
	const before = await displayValue(target);
	assert.notEqual(before, "7", "The scratch Calculator must start at a value other than 7");
	await call("element_press", { ref: seven.ref });
	assert.equal(await displayValue(target), "7");
	console.log(`PASS Calculator AX press changed the display from ${before} to exactly 7`);

	const hermes = (await read("list_windows", { limit: 500 }))
		.find(window => /^Hermes(?: Agent| Desktop)?$/i.test(window.title) || /^hermes(?:[- ](?:agent|desktop))?(?:\.exe)?$/i.test(window.app));
	if (hermes) {
		const tree = await call("ax_tree", { target: hermes.id, maxDepth: 2, maxNodes: 20 });
		assert.match(tree, /\bnodes=[1-9]\d*/);
		console.log("PASS read Hermes desktop accessibility tree without sending input");
	} else {
		console.log("SKIP Hermes desktop: no matching window");
	}
} catch (error) {
	console.error(`FAIL ${error.message}`);
	process.exitCode = 1;
} finally {
	try {
		if (scratch && (await calculators()).some(window => window.id === scratch.id)) {
			const digit = await find(scratch.id, "Seven");
			await call("element_focus", { ref: digit.ref });
			const close = await find(scratch.id, "Close Calculator");
			await call("element_press", { ref: close.ref });
			for (let i = 0; i < 20 && (await calculators()).some(window => window.id === scratch.id); i++) await sleep(100);
			assert(!(await calculators()).some(window => window.id === scratch.id), "The scratch Calculator did not close");
			console.log("PASS scratch Calculator closed");
		}
	} catch (error) {
		console.error(`FAIL cleanup: ${error.message}`);
		process.exitCode = 1;
	} finally {
		server.close();
	}
}
