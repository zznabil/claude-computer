import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

test("process inventory tracks an unmarked descendant and verifies both exits", { skip: process.platform !== "win32" }, () => {
	const source = new URL("./scorecard-processes.mjs", import.meta.url).href;
	const parent = `
		const { spawn } = require("node:child_process");
		const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], { stdio: ["pipe", "ignore", "inherit"] });
		process.stdin.on("end", () => child.stdin.end()).resume();
		console.log(child.pid);
	`;
	const script = `
		import { once } from "node:events";
		import { spawn } from "node:child_process";
		import { startProcessInventory } from ${JSON.stringify(source)};
		const monitor = await startProcessInventory();
		const parent = spawn(process.execPath, ["-e", ${JSON.stringify(parent)}], { stdio: ["pipe", "pipe", "inherit"] });
		const exited = once(parent, "exit");
		try {
			const [output] = await once(parent.stdout, "data");
			const grandchild = Number(String(output).trim());
			const during = await monitor.snapshot();
			parent.stdin.end();
			await exited;
			const after = await monitor.snapshot();
			console.log(JSON.stringify({ root: process.pid, parent: parent.pid, grandchild, during, after }));
		} finally {
			parent.stdin.end();
			await monitor.stop();
		}
	`;
	const result = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script],
		{ encoding: "utf8", windowsHide: true, timeout: 20_000 }));
	assert.deepEqual(new Set(result.during.live.map(p => p.pid)), new Set([result.parent, result.grandchild]));
	assert.equal(result.during.live.every(p => !!p.started), true);
	assert.deepEqual(new Set(result.after.admissions), new Set([result.root, result.parent, result.grandchild]));
	assert.equal(result.after.active, 1);
	assert.equal(result.after.total, result.after.admissions.length);
	assert.deepEqual(result.after.live, []);
});
