// Live baseline/verification script for non-Excel issues: #6, #10, #11.
// Launches its own scratch Notepad window(s) and closes them without saving.
// Usage: node test/live-issues-basic.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, textOf } from "./client.mjs";

if (process.platform !== "win32") {
	console.log("skipped: Windows only");
	process.exit(0);
}

const dir = mkdtempSync(path.join(os.tmpdir(), "computer-basic-"));
const name1 = `live-basic-1-${process.pid}.txt`;
const name2 = `live-basic-2-${process.pid}.txt`;
const file1 = path.join(dir, name1);
const file2 = path.join(dir, name2);
writeFileSync(file1, "");
writeFileSync(file2, "");

const s = startServer();
await s.init();
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function timedCall(tool, args) {
	const t0 = Date.now();
	const r = await s.call(tool, args);
	return { r, ms: Date.now() - t0, text: textOf(r), isError: !!r.isError };
}

async function launchNotepad(file, titlePart) {
	spawn("powershell.exe", ["-NoProfile", "-Command", `Start-Process notepad.exe -ArgumentList '"${file}"'`], { stdio: "ignore" });
	const r = await s.call("list_windows", { title: titlePart, wait: 10000 });
	if (r.isError) throw new Error(`list_windows(${titlePart}): ${textOf(r)}`);
	const win = JSON.parse(textOf(r))[0];
	if (!win) throw new Error(`Window ${titlePart} did not appear`);
	for (let i = 0; i < 20 && !win.focused; i++) {
		await sleep(150);
		const cur = JSON.parse(textOf(await s.call("list_windows", { title: titlePart })))[0];
		if (cur?.focused) return cur;
	}
	return win;
}

async function closeNotepad(id) {
	if (!id) return;
	const m = await s.call("menu_select", { target: id, path: ["File", "Exit"] });
	if (m.isError) {
		await s.call("press_keys", { target: id, keys: "alt+f4" });
	}
	for (let i = 0; i < 12; i++) {
		await sleep(200);
		const r = await s.call("ax_find", { target: id, role: "button", title: "Don't Save" });
		if (r.isError) return;
		const btn = JSON.parse(textOf(r))[0];
		if (btn) {
			const p = await s.call("element_press", { ref: btn.ref });
			if (p.isError) await s.call("element_click", { ref: btn.ref });
			return;
		}
	}
}

let id1, id2;
try {
	const w1 = await launchNotepad(file1, name1);
	id1 = w1.id;
	console.log(`Launched Notepad 1: id=${id1} title=${JSON.stringify(w1.title)}`);

	// --- Issue #10: raise_window target alias & window:<id> prefix ---
	const r10a = await timedCall("raise_window", { target: id1 });
	console.log(`[#10a] raise_window({target: ${id1}}) -> isError=${r10a.isError} (${r10a.ms}ms): ${r10a.text}`);

	const r10b = await timedCall("ax_tree", { target: `window:${id1}` });
	console.log(`[#10b] ax_tree({target: "window:${id1}"}) -> isError=${r10b.isError} (${r10b.ms}ms): ${r10b.text.split("\n")[0]}`);

	// --- Issue #6: type_text with \t ---
	let field = JSON.parse(textOf(await s.call("ax_find", { target: id1, role: "textfield", limit: 1 })))[0];
	await s.call("element_focus", { ref: field.ref });
	let r6 = await timedCall("type_text", { target: id1, text: "A\tB\nC" });
	if (r6.isError && /refused to activate/.test(r6.text)) {
		await s.call("element_focus", { ref: field.ref });
		r6 = await timedCall("type_text", { target: id1, text: "A\tB\nC" });
	}
	await sleep(200);
	field = JSON.parse(textOf(await s.call("ax_find", { target: id1, role: "textfield", limit: 1 })))[0];
	console.log(`[#6] type_text("A\\tB\\nC") -> isError=${r6.isError} (${r6.ms}ms): ${r6.text}; readback=${JSON.stringify(field?.value)}`);

	// --- Issue #11a: click after reset_session without screenshot ---
	const rs = await timedCall("reset_session", {});
	console.log(`[#11-reset] reset_session -> isError=${rs.isError} (${rs.ms}ms): ${rs.text}`);
	const r11a = await timedCall("click", { target: id1, x: 100, y: 150 });
	console.log(`[#11a] click({target: ${id1}, x: 100, y: 150}) after reset -> isError=${r11a.isError} (${r11a.ms}ms): ${r11a.text}`);

	// --- Issue #11b: element_click when occluded ---
	const w2 = await launchNotepad(file2, name2);
	id2 = w2.id;
	console.log(`Launched Notepad 2 (occluder): id=${id2}`);
	// Move/focus w2 so it occludes w1's area, then try element_click on w1's Settings or File menu item / textfield
	await s.call("raise_window", { id: id2 });
	await sleep(300);
	const f1 = JSON.parse(textOf(await s.call("ax_find", { target: id1, role: "textfield", limit: 1 })))[0];
	const r11b = await timedCall("element_click", { ref: f1.ref });
	console.log(`[#11b] element_click on occluded textfield -> isError=${r11b.isError} (${r11b.ms}ms): ${r11b.text}`);
} catch (err) {
	console.error("ERROR:", err);
	process.exitCode = 1;
} finally {
	await closeNotepad(id2);
	await closeNotepad(id1);
	s.close();
	try { rmSync(dir, { recursive: true, force: true }); } catch {}
}
