// Live baseline/verification script for Excel issues: #2, #4, #5, #6, #8, #9.
// Launches its own isolated Excel instance (/x) with a throwaway workbook in %TEMP%,
// drives UIA/AX in the background where possible, and closes it in finally without saving.
// Usage: node test/live-issues-excel.mjs [--only <issue>]
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, textOf } from "./client.mjs";

if (process.platform !== "win32") {
	console.log("skipped: Windows only");
	process.exit(0);
}

const args = process.argv.slice(2);
const onlyIdx = args.indexOf("--only");
const only = onlyIdx >= 0 ? args[onlyIdx + 1] : null;
const shouldRun = id => !only || only === id;

const dir = mkdtempSync(path.join(os.tmpdir(), "computer-excel-"));
const wbName = `live-excel-${process.pid}.xlsx`;
const wbPath = path.join(dir, wbName);

execFileSync("powershell.exe", [
	"-NoProfile",
	"-Command",
	`$xl = New-Object -ComObject Excel.Application; $xl.Visible = $false; $xl.DisplayAlerts = $false; $wb = $xl.Workbooks.Add(); $ws = $wb.Worksheets.Item(1); $ws.Cells.Item(1,1).Value2 = 'Jan'; $ws.Cells.Item(2,1).Value2 = 'alpha-1'; $wb.SaveAs('${wbPath.replace(/'/g, "''")}'); $wb.Close($false); $xl.Quit(); [System.Runtime.Interopservices.Marshal]::ReleaseComObject($xl) | Out-Null`
], { stdio: "inherit" });

const s = startServer();
await s.init();
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function timedCall(tool, toolArgs) {
	const t0 = Date.now();
	const r = await s.call(tool, toolArgs);
	return { r, ms: Date.now() - t0, text: textOf(r), isError: !!r.isError };
}

/** ax_find that logs an error reply and returns [] instead of crashing on JSON.parse. */
async function find(target, query) {
	const r = await s.call("ax_find", { target, ...query });
	if (r.isError) {
		console.log(`[ax_find error] target=${target} ${JSON.stringify(query)}: ${textOf(r)}`);
		return [];
	}
	return JSON.parse(textOf(r));
}

/**
 * Close a message box by id, by keystroke first: while it is up, accessibility calls into its app can
 * block (see #4), so an ax_find for its OK button would time out. Resolves to how it closed, or false.
 */
async function dismiss(id) {
	const gone = async () => {
		for (let i = 0; i < 20; i++) {
			const all = JSON.parse(textOf(await s.call("list_windows", {})));
			if (!all.some(w => String(w.id) === String(id))) return true;
			await sleep(100);
		}
		return false;
	};
	for (const keys of ["enter", "escape"]) {
		const r = await s.call("press_keys", { target: id, keys });
		if (r.isError) console.log(`[dismiss] press_keys(${keys}) on ${id}: ${textOf(r)}`);
		if (await gone()) return keys;
	}
	const ok = (await find(id, { role: "button", title: "OK", exact: true, limit: 1 }))[0];
	if (ok) await s.call("element_press", { ref: ok.ref });
	return (await gone()) ? "OK button" : false;
}

async function findWindowByTitle(titleSub, waitMs = 4000) {
	const r = await s.call("list_windows", { title: titleSub, wait: waitMs });
	if (r.isError) return null;
	return JSON.parse(textOf(r))[0] ?? null;
}

let excelPid;
let excelId;

try {
	const psOut = execFileSync("powershell.exe", [
		"-NoProfile",
		"-Command",
		`$p = Start-Process 'C:\\Program Files\\Microsoft Office\\Root\\Office16\\EXCEL.EXE' -ArgumentList '/x', '"${wbPath}"' -PassThru; Write-Output $p.Id`
	], { encoding: "utf8" }).trim();
	excelPid = Number(psOut);
	console.log(`Launched isolated Excel pid=${excelPid} file=${wbName}`);

	const lw = await s.call("list_windows", { title: wbName, wait: 10000 });
	if (lw.isError) throw new Error(`list_windows: ${textOf(lw)}`);
	const win = JSON.parse(textOf(lw))[0];
	if (!win) throw new Error(`Excel window ${wbName} did not appear`);
	excelId = win.id;
	console.log(`Excel window: id=${excelId} focused=${win.focused} title=${JSON.stringify(win.title)}`);

	// --- #6: type_text with \t ---
	if (shouldRun("6")) {
		const b1Before = await s.call("ax_find", { target: excelId, title: "\"B\" 1", limit: 2 });
		const b1Node = !b1Before.isError ? JSON.parse(textOf(b1Before))[0] : null;
		if (b1Node) await s.call("element_focus", { ref: b1Node.ref });
		await sleep(150);
		const r6 = await timedCall("type_text", { target: excelId, text: "Item\tPrice\n" });
		await sleep(300);
		console.log(`[#6] type_text("Item\\tPrice\\n") -> isError=${r6.isError} (${r6.ms}ms): ${r6.text}`);
		const cellItem = await s.call("ax_find", { target: excelId, value: "Item", limit: 3 });
		const cellPrice = await s.call("ax_find", { target: excelId, value: "Price", limit: 3 });
		const cells = {};
		for (const name of ["A1", "B1", "C1"]) cells[name] = (await find(excelId, { title: name, exact: true, limit: 1 }))[0]?.value ?? null;
		console.log(`[#6-check] focused B1 first: ${!!b1Node}; cells after typing: ${JSON.stringify(cells)}`);
		console.log(`[#6-check] ax_find(value:"Item"): ${!cellItem.isError ? JSON.stringify(JSON.parse(textOf(cellItem)).map(n => ({ role: n.role, title: n.title, value: n.value }))) : textOf(cellItem)}`);
		console.log(`[#6-check] ax_find(value:"Price"): ${!cellPrice.isError ? JSON.stringify(JSON.parse(textOf(cellPrice)).map(n => ({ role: n.role, title: n.title, value: n.value }))) : textOf(cellPrice)}`);
	}

	// --- #2: ctrl+h opens Find and Replace ---
	if (shouldRun("2")) {
		const r2 = await timedCall("press_keys", { target: excelId, keys: "ctrl+h" });
		console.log(`[#2] press_keys("ctrl+h") -> isError=${r2.isError} (${r2.ms}ms): ${r2.text}`);
		const frWin = await findWindowByTitle("Find and Replace", 1500);
		if (frWin) {
			await s.call("press_keys", { target: frWin.id, keys: "escape" });
			await sleep(200);
		}
	}

	// --- #4: element_press on Replace All opens modal ---
	if (shouldRun("4")) {
		const fsBtn = (await find(excelId, { title: "Find & Select", limit: 3 }))[0];
		if (fsBtn) {
			await s.call("element_press", { ref: fsBtn.ref });
			await sleep(300);
			const repItem = (await find(excelId, { title: "Replace", limit: 3 }))[0];
			if (repItem) await s.call("element_press", { ref: repItem.ref });
		}
		const frWin = await findWindowByTitle("Find and Replace", 4000);
		console.log(`[#4-setup] Find and Replace window present: ${!!frWin} (id=${frWin?.id})`);
		if (frWin) {
			const findBox = (await find(frWin.id, { role: "combobox", title: "Find what", limit: 1 }))[0]
				?? (await find(frWin.id, { role: "textfield", limit: 1 }))[0];
			if (findBox) await s.call("element_set_value", { ref: findBox.ref, value: "-" });
			const repAll = (await find(frWin.id, { role: "button", title: "Replace All", limit: 1 }))[0];
			if (repAll) {
				const r4 = await timedCall("element_press", { ref: repAll.ref });
				console.log(`[#4] element_press("Replace All") -> isError=${r4.isError} (${r4.ms}ms): ${r4.text}`);
				// Dismiss the message box the press opened, by the id the reply names, before any other AX call.
				const alertId = /new window opened: id (\S+)/.exec(r4.text)?.[1];
				if (alertId) console.log(`[#4-cleanup] message box ${alertId} dismissed: ${await dismiss(alertId)}`);
				else console.log("[#4-cleanup] reply named no new window");
			}
			await s.call("press_keys", { target: frWin.id, keys: "escape" });
			await sleep(200);
		}
	}

	// --- #8 & #5: Format Cells via "Format Cell Font" button ---
	if (shouldRun("8") || shouldRun("5")) {
		const fcBtn = (await find(excelId, { title: "Format Cell Font", role: "button", limit: 3 }))[0];
		if (fcBtn) await s.call("element_press", { ref: fcBtn.ref });
		const fcWin = await findWindowByTitle("Format Cells", 4000);
		console.log(`[#8/#5-setup] Format Cells window present: ${!!fcWin} (id=${fcWin?.id})`);
		if (fcWin) {
			if (shouldRun("8")) {
				const r8 = await timedCall("ax_find", { target: fcWin.id, title: "Bold", limit: 5 });
				const matches = !r8.isError ? JSON.parse(r8.text).map(n => ({ role: n.role, title: n.title })) : r8.text;
				console.log(`[#8] ax_find({title:"Bold", limit:5}) -> isError=${r8.isError} (${r8.ms}ms): ${JSON.stringify(matches)}`);
				const r8e = await timedCall("ax_find", { target: fcWin.id, title: "Bold", exact: true, limit: 5 });
				const exactMatches = !r8e.isError ? JSON.parse(r8e.text).map(n => ({ role: n.role, title: n.title })) : r8e.text;
				console.log(`[#8-exact] ax_find({title:"Bold", exact:true, limit:5}) -> isError=${r8e.isError} (${r8e.ms}ms): ${JSON.stringify(exactMatches)}`);
			}
			if (shouldRun("5")) {
				const numTab = (await find(fcWin.id, { title: "Number", limit: 1 }))[0];
				if (numTab) await s.call("element_press", { ref: numTab.ref });
				await sleep(250);
				const customItem = (await find(fcWin.id, { title: "Custom", exact: true, limit: 1 }))[0];
				if (customItem) {
					await s.call("element_click", { ref: customItem.ref });
					await sleep(250);
				}
				const typeBox = (await find(fcWin.id, { role: "textfield", title: "Type:", limit: 1 }))[0];
				if (typeBox) {
					const r5 = await timedCall("element_set_value", { ref: typeBox.ref, value: "dd-mmm-yyyy" });
					console.log(`[#5] element_set_value("dd-mmm-yyyy") on Format Cells Type: -> isError=${r5.isError} (${r5.ms}ms): ${r5.text}`);
				} else {
					console.log("[#5] Type: textfield not found");
				}
			}
			await s.call("press_keys", { target: fcWin.id, keys: "escape" });
			await sleep(200);
		}
	}

	// --- #9: Home -> Format ribbon popup missing Rename Sheet ---
	if (shouldRun("9")) {
		const fmtMatches = (await find(excelId, { title: "Format", role: "menuitem", limit: 20 }));
		const fmtBtn = fmtMatches.find(n => n.title === "Format");
		if (fmtBtn) {
			await s.call("element_press", { ref: fmtBtn.ref });
			await sleep(400);
			const r9 = await timedCall("ax_find", { target: excelId, title: "Rename Sheet", role: "menuitem" });
			console.log(`[#9] ax_find({title:"Rename Sheet", role:"menuitem"}) -> isError=${r9.isError} (${r9.ms}ms): ${r9.text}`);
			await s.call("press_keys", { target: excelId, keys: "escape" });
			await sleep(150);
		} else {
			console.log(`[#9] Ribbon Format menuitem not found; matches=${JSON.stringify(fmtMatches.map(n => ({ role: n.role, title: n.title })))}`);
		}
	}
} catch (err) {
	console.error("ERROR:", err);
	process.exitCode = 1;
} finally {
	s.close();
	if (excelPid) {
		try {
			execFileSync("powershell.exe", ["-NoProfile", "-Command", `Stop-Process -Id ${excelPid} -Force -ErrorAction SilentlyContinue`], { stdio: "ignore" });
		} catch {}
	}
	try { rmSync(dir, { recursive: true, force: true }); } catch {}
}
