// Live verification for #11 (frame: "window" without screenshot, and covered element_click fallback).
// Usage: node test/live-issue-11.mjs
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, textOf } from "./client.mjs";

if (process.platform !== "win32") {
	console.log("skipped: Windows only");
	process.exit(0);
}

const dir = mkdtempSync(path.join(os.tmpdir(), "computer-i11-"));
const wbName = `live-i11-${process.pid}.xlsx`;
const wbPath = path.join(dir, wbName);
const noteName = `live-i11-note-${process.pid}.txt`;
const notePath = path.join(dir, noteName);
writeFileSync(notePath, "");

execFileSync("powershell.exe", [
	"-NoProfile",
	"-Command",
	`$xl = New-Object -ComObject Excel.Application; $xl.Visible = $false; $xl.DisplayAlerts = $false; $wb = $xl.Workbooks.Add(); $ws = $wb.Worksheets.Item(1); $ws.Cells.Item(1,1).Value2 = 'A1Val'; $ws.Cells.Item(2,2).Value2 = 'B2Val'; $wb.SaveAs('${wbPath.replace(/'/g, "''")}'); $wb.Close($false); $xl.Quit(); [System.Runtime.Interopservices.Marshal]::ReleaseComObject($xl) | Out-Null`
], { stdio: "inherit" });

const s = startServer();
await s.init();
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function timedCall(tool, toolArgs) {
	const t0 = Date.now();
	const r = await s.call(tool, toolArgs);
	return { r, ms: Date.now() - t0, text: textOf(r), isError: !!r.isError };
}

let excelPid;
let noteId;
try {
	const psOut = execFileSync("powershell.exe", [
		"-NoProfile",
		"-Command",
		`$p = Start-Process 'C:\\Program Files\\Microsoft Office\\Root\\Office16\\EXCEL.EXE' -ArgumentList '/x', '"${wbPath}"' -PassThru; Write-Output $p.Id`
	], { encoding: "utf8" }).trim();
	excelPid = Number(psOut);

	const lw = await s.call("list_windows", { title: wbName, wait: 10000 });
	const win = JSON.parse(textOf(lw))[0];
	if (!win) throw new Error("Excel window did not appear");
	const excelId = win.id;
	console.log(`Excel window: id=${excelId} rect=(${win.x},${win.y} ${win.width}x${win.height})`);
	await sleep(600);

	// Find cell B2 bounds
	const b2Res = await s.call("ax_find", { target: excelId, value: "B2Val", limit: 5 });
	const b2 = JSON.parse(textOf(b2Res))[0];
	if (!b2) throw new Error("B2 cell not found");
	const cx = Math.round(b2.x + b2.width / 2 - win.x);
	const cy = Math.round(b2.y + b2.height / 2 - win.y);
	console.log(`B2 bounds: (${b2.x},${b2.y} ${b2.width}x${b2.height}) -> window-frame (${cx},${cy})`);

	// Case 1: reset_session, then click without frame -> InvalidCoordinateFrame + hint
	await s.call("reset_session", {});
	const cNoFrame = await timedCall("click", { target: excelId, x: cx, y: cy });
	console.log(`[Case 1 - click without frame after reset] isError=${cNoFrame.isError} (${cNoFrame.ms}ms): ${cNoFrame.text}`);

	// Case 2: reset_session, then click with frame: "window"
	await s.call("reset_session", {});
	const cWin = await timedCall("click", { target: excelId, x: cx, y: cy, frame: "window" });
	console.log(`[Case 2 - click with frame:"window" after reset] isError=${cWin.isError} (${cWin.ms}ms): ${cWin.text}`);
	await sleep(250);
	await s.call("type_text", { target: excelId, text: "ClickedB2\n" });
	await sleep(250);
	const b2After = JSON.parse(textOf(await s.call("ax_find", { target: excelId, value: "ClickedB2", limit: 3 })));
	console.log(`[Case 2 - cell after click+type] ${JSON.stringify(b2After.map(n => ({ title: n.title, value: n.value })))}`);

	// Case 3: element_click on a button covered by another window
	spawn("powershell.exe", ["-NoProfile", "-Command", `Start-Process notepad.exe -ArgumentList '"${notePath}"'`], { stdio: "ignore" });
	const nLw = await s.call("list_windows", { title: noteName, wait: 10000 });
	const nWin = JSON.parse(textOf(nLw))[0];
	noteId = nWin?.id;
	console.log(`Occluder Notepad: id=${noteId} rect=(${nWin?.x},${nWin?.y} ${nWin?.width}x${nWin?.height})`);
	if (noteId) {
		const candidates = JSON.parse(textOf(await s.call("ax_find", { target: excelId, role: "button", limit: 300 })));
		const covered = candidates.find(n => {
			if (!n.width || !n.height) return false;
			const mx = n.x + n.width / 2;
			const my = n.y + n.height / 2;
			return mx > nWin.x + 20 && mx < nWin.x + nWin.width - 20 && my > nWin.y + 40 && my < nWin.y + nWin.height - 20;
		});
		if (covered) {
			console.log(`Covered target: ${covered.role} ${JSON.stringify(covered.title)} at (${covered.x},${covered.y} ${covered.width}x${covered.height})`);
			const ec = await timedCall("element_click", { ref: covered.ref });
			console.log(`[Case 3 - element_click on covered element] isError=${ec.isError} (${ec.ms}ms): ${ec.text}`);
		} else {
			console.log("[Case 3] No pressable Excel button found inside Notepad rect");
		}
	}
} finally {
	if (noteId) {
		await s.call("menu_select", { target: noteId, path: ["File", "Exit"] });
	}
	s.close();
	if (excelPid) {
		try {
			execFileSync("powershell.exe", ["-NoProfile", "-Command", `Stop-Process -Id ${excelPid} -Force -ErrorAction SilentlyContinue`], { stdio: "ignore" });
		} catch {}
	}
	try { rmSync(dir, { recursive: true, force: true }); } catch {}
}
