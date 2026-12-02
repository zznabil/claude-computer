// Windows live check with a uniquely named scratch Notepad document.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { decodePng } from "../server/blank.mjs";
import { estimateImageTokens, imageCostLine } from "../server/image-cost.mjs";
import { startServer, textOf } from "./client.mjs";

if (process.platform !== "win32") {
	console.log("SKIP: requires Windows Notepad");
	process.exit(2);
}

const dir = mkdtempSync(path.join(os.tmpdir(), "paotui-delta-"));
const name = "p23-" + process.pid + ".txt";
const file = path.join(dir, name);
writeFileSync(file, "");
const server = startServer();
const call = async (tool, args) => {
	const reply = await server.call(tool, args);
	assert(!reply.isError, tool + ": " + textOf(reply));
	return reply;
};
const read = async (tool, args) => JSON.parse(textOf(await call(tool, args)));
const image = reply => {
	const block = reply.content.find(c => c.type === "image");
	if (!block) return;
	const png = Buffer.from(block.data, "base64");
	return { bytes: png.length, ...decodePng(png) };
};
const tokens = ({ width, height }) => estimateImageTokens(width * height);
const caption = reply => textOf(reply).split("\n").find(line => line.startsWith("Caption: "));
const caps = { maxWidth: 1366, maxHeight: 768 };
const checkCosts = process.argv.includes("--cost-aware");
const windows = (wait = 0) => read("list_windows", { title: name, wait });
let existingWindows = new Set();
let restoreSize = false;

function powerShell(command, extraEnv) {
	const child = spawn("powershell.exe", ["-NoProfile", "-Command", command], {
		env: { ...process.env, ...extraEnv }, stdio: "ignore",
	});
	return new Promise((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", code => code === 0 ? resolve() : reject(new Error("PowerShell exited " + code)));
	});
}

async function closeScratch() {
	const [w] = await windows();
	if (!w) return;
	if (restoreSize) {
		const [restore] = await read("ax_find", { target: w.id, role: "button", title: "Restore" });
		if (restore) await call("element_press", { ref: restore.ref });
	}
	if (existingWindows.has(w.id)) {
		// Ctrl+W closes only the scratch tab when Windows reused a Notepad window.
		await call("press_keys", { target: w.id, keys: "ctrl+w" });
	} else {
		await call("menu_select", { target: w.id, path: ["File", "Exit"] });
	}
	for (let i = 0; i < 30; i++) {
		if (!(await windows()).length) return;
		const reply = await server.call("ax_find", { target: w.id, role: "button", title: "Don't Save", exact: true });
		const discard = reply.isError ? undefined : JSON.parse(textOf(reply))[0];
		if (discard) {
			const pressed = await server.call("element_press", { ref: discard.ref });
			if (pressed.isError) await call("element_click", { ref: discard.ref });
		}
		await sleep(150);
	}
	throw new Error("The scratch document did not close");
}

try {
	await server.init();
	existingWindows = new Set((await read("list_windows", {})).map(w => w.id));
	await powerShell("Start-Process notepad.exe -ArgumentList ('\"' + $env:PAOTUI_DELTA_SCRATCH_FILE + '\"')", {
		PAOTUI_DELTA_SCRATCH_FILE: file,
	});
	let [w] = await windows(9000);
	assert(w, "The scratch document did not open");
	const target = w.id;
	if (!w.focused) {
		// A shell-launched Notepad can open behind the desktop's current foreground app.
		console.log("Waiting for the scratch Notepad window to gain focus: " + name);
		await powerShell("$shell = New-Object -ComObject WScript.Shell; [void]$shell.AppActivate($env:PAOTUI_DELTA_SCRATCH_TITLE)", {
			PAOTUI_DELTA_SCRATCH_TITLE: w.title,
		});
		for (let i = 0; i < 60 && !w.focused; i++) {
			await sleep(150);
			w = (await windows()).find(window => window.id === target) ?? w;
		}
	}
	const shot = (options = {}) => call("screenshot", { target, ...options });
	const field = async () => {
		const [edit] = await read("ax_find", { target, role: "textfield", limit: 1 });
		assert(edit?.ref, "Notepad's edit field is unavailable");
		return edit;
	};
	const input = async (tool, args) => {
		const reply = await server.call(tool, args);
		if (!reply.isError) return;
		assert(/refused to activate the exact target window.*no input was sent/.test(textOf(reply)), textOf(reply));
		await call("element_focus", { ref: (await field()).ref });
		await call(tool, args);
	};

	if (checkCosts) {
		if (w.width <= 1366 && !existingWindows.has(target)) {
			const maximize = async () => {
				const [button] = await read("ax_find", { target, role: "button", title: "Maximize", exact: true });
				return button && server.call("element_press", { ref: button.ref });
			};
			let result = await maximize();
			if (result?.isError && /no action was sent/i.test(textOf(result))) {
				const raised = await server.call("raise_window", { id: target });
				if (!raised.isError) result = await maximize();
			}
			restoreSize = Boolean(result && !result.isError);
			for (let i = 0; restoreSize && i < 20 && w.width <= 1366; i++) {
				await sleep(100);
				w = (await windows()).find(window => window.id === target) ?? w;
			}
		}
		console.log("Cost check Notepad window: " + w.width + "x" + w.height);
	}

	// Make the dirty-tab marker stable before the baseline.
	const before = "beforetest";
	const typed = "screenshot";
	await input("element_type", { ref: (await field()).ref, text: before });
	await sleep(500);
	assert.equal((await field()).value.trimEnd(), before);
	const baselineReply = await shot(caps);
	const baseline = image(baselineReply);
	assert(baseline?.width, "Missing baseline PNG");
	assert(caption(baselineReply)?.includes(name), "Full caption must name the scratch window");
	assert(caption(baselineReply).endsWith(`${baseline.width}x${baseline.height} full; frame: f1; supersedes: none`));
	let unchanged;
	for (let i = 0; i < 8 && !unchanged; i++) {
		const reply = await shot({ changes: true });
		if (/^no change\b/.test(textOf(reply))) unchanged = reply;
		else await sleep(60);
	}
	assert(unchanged && !image(unchanged), "A stable frame must say no change without an image");
	// A transient large change during stabilisation can return a new full frame.
	const baseId = /no change; base: (f\d+); supersedes: none$/.exec(caption(unchanged))?.[1];
	assert(baseId, "No-change caption must identify its full frame");
	console.log("PASS unchanged screenshot has no image");

	// Replace an equal-length word so Notepad's character count and column stay fixed.
	await input("press_keys", { target, keys: "ctrl+a" });
	await input("element_type", { ref: (await field()).ref, text: typed });
	await sleep(300);
	const edit = await field();
	assert.equal(edit.value.trimEnd(), typed);
	const reply = await shot({ changes: true });
	const diff = image(reply);
	const status = textOf(reply);
	const match = /^changes \S+ (\{[^\n]+\}); input coordinate frame (\d+)x(\d+)/.exec(status);
	assert(match && diff?.width, "Expected a delta crop. " + status);
	assert(status.includes(imageCostLine(diff.width, diff.height)));
	const box = JSON.parse(match[1]);
	assert(caption(reply)?.endsWith(`changes ${box.width}x${box.height}@${box.x},${box.y}; base: ${baseId}; supersedes: none`));
	assert.deepEqual([Number(match[2]), Number(match[3])], [baseline.width, baseline.height]);
	assert.deepEqual([diff.width, diff.height], [box.width, box.height]);
	const area = diff.width * diff.height / (baseline.width * baseline.height);
	assert(area < 0.10, "The crop " + JSON.stringify(box) + " covered " + (area * 100).toFixed(2) + "% of the full frame");
	assert(Number.isFinite(edit.x) && Number.isFinite(edit.y), "The Notepad edit field has no accessible bounds");
	const editorX = (edit.x - w.x) * baseline.width / w.width;
	const editorY = (edit.y - w.y) * baseline.height / w.height;
	assert(box.x + box.width > editorX && box.x < editorX + 175
		&& box.y + box.height > editorY && box.y < editorY + 55,
		"The crop missed the edit field's first line. " + JSON.stringify({ box, editorX, editorY }));
	console.log("PASS typed text verified by AX, crop over first line " + JSON.stringify(box) +
		" (" + (area * 100).toFixed(2) + "% of frame area)");

	const zoom = await shot({ region: { x: box.x, y: box.y, width: 8, height: 8 } });
	assert(textOf(zoom).includes("input coordinate frame " + baseline.width + "x" + baseline.height));
	assert(caption(zoom)?.endsWith(`zoom 8x8@${box.x},${box.y}; base: ${baseId}; supersedes: none`));
	console.log("PASS delta preserved the full input frame");

	const fullReply = await shot(caps);
	const full = image(fullReply);
	assert(full?.width, "Missing full PNG for the post-typing state");
	const nextId = `f${Number(baseId.slice(1)) + 1}`;
	assert(caption(fullReply)?.endsWith(`full; frame: ${nextId}; supersedes: ${baseId}`));
	console.log("PASS live captions identify the target, crops, full frames and supersession");
	assert(textOf(fullReply).includes(imageCostLine(full.width, full.height)));
	const size = img => [img.width + "x" + img.height, img.bytes + " bytes", imageCostLine(img.width, img.height)].join(", ");
	console.log("Full PNG: " + size(full));
	if (checkCosts) {
		const lowReply = await shot({ detail: "low" });
		const low = image(lowReply);
		assert(low?.width && low.width <= 1024 && low.height <= 576 && tokens(low) <= tokens(full));
		assert(textOf(lowReply).includes(imageCostLine(low.width, low.height)));
		console.log("Low preset PNG: " + size(low));
		if (tokens(low) === tokens(full)) console.log("SKIP preset savings: this window already fits the low preset");
		const localX = edit.x - w.x + 2;
		const localY = edit.y - w.y + 9;
		await input("click", { target, x: Math.round(localX * low.width / w.width), y: Math.round(localY * low.height / w.height) });
		await input("press_keys", { target, keys: "delete" });
		await input("element_type", { ref: (await field()).ref, text: "X" });
		assert.equal((await field()).value.trimEnd(), "X" + typed.slice(1));
		console.log("PASS preset-frame click reached the start of the edit line");
		await input("click", { target, frame: "window", x: localX, y: localY });
		await input("press_keys", { target, keys: "delete" });
		await input("element_type", { ref: (await field()).ref, text: "Y" });
		assert.equal((await field()).value.trimEnd(), "Y" + typed.slice(1));
		console.log("PASS frame: window click reached the same position after the preset");
		// Match the baseline's caret column so the status bar stays out of the crop.
		await input("press_keys", { target, keys: "end" });
		await sleep(300);
		const afterClick = await shot({ changes: true });
		const crop = image(afterClick);
		assert(crop && /^changes \S+ /.test(textOf(afterClick)), "Expected a crop after frame: window. " + textOf(afterClick));
		assert(textOf(afterClick).includes("input coordinate frame " + low.width + "x" + low.height));
		assert(crop.width * crop.height < low.width * low.height / 10, "Expected an edit-line crop after frame: window");
		console.log("PASS window-coordinate click preserved the low delta baseline: " + size(crop));
	}
	console.log("Delta PNG: " + size(diff));
	console.log("Savings: " + (100 * (1 - diff.bytes / full.bytes)).toFixed(1) + "% PNG bytes, " +
		(100 * (1 - tokens(diff) / tokens(full))).toFixed(1) + "% estimated visual tokens");
} catch (error) {
	console.error("FAIL " + error.message);
	process.exitCode = 1;
} finally {
	try {
		await closeScratch();
		assert.equal(readFileSync(file, "utf8"), "");
		console.log("PASS scratch Notepad closed without saving");
		rmSync(file);
		rmdirSync(dir);
	} catch (error) {
		console.error("FAIL cleanup: " + error.message);
		process.exitCode = 1;
	} finally {
		server.close();
	}
}
