// Live verification for #7 (background drag hint) and #9 (empty ax_find lists sibling windows).
// Usage: node test/live-issue-7-9.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, textOf } from "./client.mjs";

if (process.platform !== "win32") {
	console.log("skipped: Windows only");
	process.exit(0);
}

const dir = mkdtempSync(path.join(os.tmpdir(), "paotui-i79-"));
const wbName = `live-i79-${process.pid}.xlsx`;
const wbPath = path.join(dir, wbName);

execFileSync("powershell.exe", [
	"-NoProfile",
	"-Command",
	`$xl = New-Object -ComObject Excel.Application; $xl.Visible = $false; $xl.DisplayAlerts = $false; $wb = $xl.Workbooks.Add(); $ws = $wb.Worksheets.Item(1); $ws.Cells.Item(1,1).Value2 = 'Jan'; $wb.SaveAs('${wbPath.replace(/'/g, "''")}'); $wb.Close($false); $xl.Quit(); [System.Runtime.Interopservices.Marshal]::ReleaseComObject($xl) | Out-Null`
], { stdio: "inherit" });

const s = startServer();
await s.init();
const sleep = ms => new Promise(r => setTimeout(r, ms));

let excelPid;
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

	// #7: background drag with frame: "window"
	const d7 = await s.call("drag", { target: excelId, frame: "window", takeover: false, path: [{ x: 100, y: 260 }, { x: 100, y: 360 }] });
	console.log(`[#7 - background drag] isError=${!!d7.isError}: ${textOf(d7)}`);

	// #9: Open Find & Replace (a sibling window of Excel's pid), then run an empty ax_find on excelId
	// "Find & Select" is on the Home tab; the ribbon may be on another tab or collapsed.
	const home = JSON.parse(textOf(await s.call("ax_find", { target: excelId, title: "Home", role: "tab", exact: true, limit: 1 })))[0];
	if (home) await s.call("element_press", { ref: home.ref });
	await sleep(400);
	const fsBtn = JSON.parse(textOf(await s.call("ax_find", { target: excelId, title: "Find & Select", limit: 3 })))[0];
	await s.call("element_press", { ref: fsBtn.ref });
	await sleep(500);
	const repItem = JSON.parse(textOf(await s.call("ax_find", { target: excelId, title: "Replace", limit: 3 })))[0];
	await s.call("element_press", { ref: repItem.ref });
	await s.call("list_windows", { title: "Find and Replace", wait: 4000 });

	const r9empty = await s.call("ax_find", { target: excelId, title: "NonExistentControlXYZ" });
	const parsed9 = JSON.parse(textOf(r9empty));
	const hint9 = r9empty.content?.find(c => c.type === "resource")?.resource?.text;
	console.log(`[#9 - empty ax_find with sibling window] isError=${!!r9empty.isError} json=${JSON.stringify(parsed9)} hint=${JSON.stringify(hint9)}`);
} finally {
	s.close();
	if (excelPid) {
		try {
			execFileSync("powershell.exe", ["-NoProfile", "-Command", `Stop-Process -Id ${excelPid} -Force -ErrorAction SilentlyContinue`], { stdio: "ignore" });
		} catch {}
	}
	try { rmSync(dir, { recursive: true, force: true }); } catch {}
}
