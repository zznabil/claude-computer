// Live verification for #4 (element_press / menu_select on modal-opening buttons).
// Launches its own isolated Excel instance (/x) with a throwaway workbook in %TEMP%,
// tests all 4 cases, and closes it in finally without saving.
// Usage: node test/live-issue-4.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, textOf } from "./client.mjs";

if (process.platform !== "win32") {
	console.log("skipped: Windows only");
	process.exit(0);
}

const dir = mkdtempSync(path.join(os.tmpdir(), "computer-i4-"));
const wbName = `live-i4-${process.pid}.xlsx`;
const wbPath = path.join(dir, wbName);

execFileSync("powershell.exe", [
	"-NoProfile",
	"-Command",
	`$xl = New-Object -ComObject Excel.Application; $xl.Visible = $false; $xl.DisplayAlerts = $false; $wb = $xl.Workbooks.Add(); $ws = $wb.Worksheets.Item(1); $ws.Cells.Item(1,1).Value2 = 'alpha-1'; $wb.SaveAs('${wbPath.replace(/'/g, "''")}'); $wb.Close($false); $xl.Quit(); [System.Runtime.Interopservices.Marshal]::ReleaseComObject($xl) | Out-Null`
], { stdio: "inherit" });

const s = startServer();
await s.init();
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function timedCall(tool, toolArgs) {
	const t0 = Date.now();
	const r = await s.call(tool, toolArgs);
	return { r, ms: Date.now() - t0, text: textOf(r), isError: !!r.isError };
}

async function findWindowByTitle(titleSub, waitMs = 4000) {
	const r = await s.call("list_windows", { title: titleSub, wait: waitMs });
	if (r.isError) return null;
	return JSON.parse(textOf(r))[0] ?? null;
}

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
	console.log(`Excel window: id=${excelId}`);

	// Case 3: Plain button (Data tab)
	const dataMatches = JSON.parse(textOf(await s.call("ax_find", { target: excelId, title: "Data", limit: 10 })));
	const dataTab = dataMatches.find(n => n.title === "Data" && (n.role === "tab" || n.role === "tabitem" || n.role === "menuitem"))
		?? dataMatches.find(n => n.title === "Data");
	if (dataTab) {
		const c3 = await timedCall("element_press", { ref: dataTab.ref });
		console.log(`[Case 3 - Data tab plain press (${dataTab.role})] isError=${c3.isError} (${c3.ms}ms): ${c3.text}`);
		await sleep(500);
	}

	// Case 2: Data -> Data Validation ribbon button (modal)
	const dvBtn = JSON.parse(textOf(await s.call("ax_find", { target: excelId, title: "Data Validation", limit: 5 })))
		.find(n => n.title === "Data Validation");
	if (dvBtn) {
		const c2 = await timedCall("element_press", { ref: dvBtn.ref });
		console.log(`[Case 2 - Data Validation] isError=${c2.isError} (${c2.ms}ms): ${c2.text}`);
		const lw2 = await timedCall("list_windows", { title: "Data Validation" });
		console.log(`[Case 4b - list_windows right after] isError=${lw2.isError} (${lw2.ms}ms): ${lw2.text}`);
		const dvWin = JSON.parse(lw2.text)[0];
		if (dvWin) {
			await s.call("press_keys", { target: dvWin.id, keys: "escape" });
			await sleep(400);
		}
	} else {
		console.log("[Case 2] Data Validation button not found");
	}

	// Switch back to Home tab for Find & Select -> Replace...
	const homeTab = JSON.parse(textOf(await s.call("ax_find", { target: excelId, title: "Home", limit: 5 })))
		.find(n => n.title === "Home");
	if (homeTab) {
		await s.call("element_press", { ref: homeTab.ref });
		await sleep(400);
	}

	// Case 1: Find & Replace -> Replace All (modal)
	const fsBtn = JSON.parse(textOf(await s.call("ax_find", { target: excelId, title: "Find & Select", limit: 3 })))[0];
	await s.call("element_press", { ref: fsBtn.ref });
	await sleep(600);
	const repItem = JSON.parse(textOf(await s.call("ax_find", { target: excelId, title: "Replace", limit: 3 })))[0];
	if (repItem) await s.call("element_press", { ref: repItem.ref });

	const frWin = await findWindowByTitle("Find and Replace", 4000);
	console.log(`Find and Replace window: ${frWin ? `id=${frWin.id}` : "NOT FOUND"}`);
	if (frWin) {
		const findField = JSON.parse(textOf(await s.call("ax_find", { target: frWin.id, role: "textfield", limit: 1 })))[0]
			?? JSON.parse(textOf(await s.call("ax_find", { target: frWin.id, role: "combobox", title: "Find what", limit: 1 })))[0];
		if (findField) {
			await s.call("element_focus", { ref: findField.ref });
			await s.call("type_text", { target: frWin.id, text: "-" });
		}
		const repAll = JSON.parse(textOf(await s.call("ax_find", { target: frWin.id, role: "button", title: "Replace All", limit: 1 })))[0];
		const c1 = await timedCall("element_press", { ref: repAll.ref });
		console.log(`[Case 1 - Replace All] isError=${c1.isError} (${c1.ms}ms): ${c1.text}`);
		const lw1 = await timedCall("list_windows", { title: "Microsoft Excel" });
		console.log(`[Case 4a - list_windows right after] isError=${lw1.isError} (${lw1.ms}ms): ${lw1.text}`);
	}
} finally {
	s.close();
	if (excelPid) {
		try {
			execFileSync("powershell.exe", ["-NoProfile", "-Command", `Stop-Process -Id ${excelPid} -Force -ErrorAction SilentlyContinue`], { stdio: "ignore" });
		} catch {}
	}
	try { rmSync(dir, { recursive: true, force: true }); } catch {}
}
