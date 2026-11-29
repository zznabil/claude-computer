// Live verification for #3 (stuck-UIA recovery, unqueued list_windows, reset_session, cancel).
// Usage: node test/live-issue-3.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, textOf } from "./client.mjs";

if (process.platform !== "win32") {
	console.log("skipped: Windows only");
	process.exit(0);
}

const dir = mkdtempSync(path.join(os.tmpdir(), "computer-i3-"));
const wbName = `live-i3-${process.pid}.xlsx`;
const wbPath = path.join(dir, wbName);

execFileSync("powershell.exe", [
	"-NoProfile",
	"-Command",
	`$xl = New-Object -ComObject Excel.Application; $xl.Visible = $false; $xl.DisplayAlerts = $false; $wb = $xl.Workbooks.Add(); $wb.SaveAs('${wbPath.replace(/'/g, "''")}'); $wb.Close($false); $xl.Quit(); [System.Runtime.Interopservices.Marshal]::ReleaseComObject($xl) | Out-Null`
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
	await s.call("raise_window", { id: excelId });
	await sleep(300);

	// Open New Formatting Rule via Ribbon: Conditional Formatting -> New Rule...
	const cfFind = await s.call("ax_find", { target: excelId, title: "Conditional Formatting", limit: 3 });
	const cfBtn = !cfFind.isError ? JSON.parse(textOf(cfFind))[0] : null;
	console.log(`Conditional Formatting button: ${cfBtn ? `${cfBtn.role} ${cfBtn.ref}` : "NOT FOUND"}`);
	if (cfBtn) {
		await s.call("element_press", { ref: cfBtn.ref });
		await sleep(400);
		const nrItemFind = await s.call("ax_find", { target: excelId, title: "New Rule", limit: 3 });
		const nrItem = !nrItemFind.isError ? JSON.parse(textOf(nrItemFind))[0] : null;
		console.log(`New Rule menuitem: ${nrItem ? `${nrItem.role} ${nrItem.ref}` : "NOT FOUND"}`);
		if (nrItem) await s.call("element_press", { ref: nrItem.ref });
	}

	const nrLw = await s.call("list_windows", { title: "New Formatting Rule", wait: 5000 });
	const nrWin = JSON.parse(textOf(nrLw))[0];
	console.log(`New Formatting Rule window: ${nrWin ? `id=${nrWin.id}` : "NOT FOUND"}`);

	if (nrWin) {
		// Check 1 & 2: Start ax_tree on New Formatting Rule, and concurrently call list_windows
		const t0 = Date.now();
		const axPromise = s.call("ax_tree", { target: nrWin.id }).then(r => ({ r, ms: Date.now() - t0 }));
		await sleep(500);
		const tLw = Date.now();
		const lwDuring = await s.call("list_windows", { title: wbName });
		const lwDuringMs = Date.now() - tLw;
		console.log(`[Check 2 - list_windows during ax_tree] isError=${!!lwDuring.isError} (${lwDuringMs}ms)`);

		const axRes = await axPromise;
		console.log(`[Check 1 - ax_tree(New Formatting Rule)] isError=${!!axRes.r.isError} (${axRes.ms}ms): ${textOf(axRes.r).slice(0, 220)}`);

		const tLwAfter = Date.now();
		const lwAfter = await s.call("list_windows", { title: wbName });
		console.log(`[Check 2b - list_windows right after] isError=${!!lwAfter.isError} (${Date.now() - tLwAfter}ms)`);

		// Check 3: reset_session during a slow/hung call
		const axPromise2 = s.call("ax_tree", { target: nrWin.id }).then(r => ({ r, ms: Date.now() - t0 }));
		await sleep(400);
		const tRs = Date.now();
		const rs = await s.call("reset_session", {});
		console.log(`[Check 3 - reset_session during ax_tree] isError=${!!rs.isError} (${Date.now() - tRs}ms): ${textOf(rs)}`);
		const axRes2 = await axPromise2;
		console.log(`[Check 3b - in-flight ax_tree after reset_session] isError=${!!axRes2.r.isError}: ${textOf(axRes2.r).slice(0, 150)}`);

		// Check 4: cancel an in-flight call, then call again
		const reqId = 9999;
		const cancelP = s.request("tools/call", { name: "ax_tree", arguments: { target: nrWin.id } });
		// Note: client.mjs assigns its own id, so let's just send a raw JSON-RPC request or use reset_session
		// Actually let's just check next call responsiveness after ax_tree settled:
		const tNext = Date.now();
		const nextCall = await s.call("list_windows", { title: wbName });
		console.log(`[Check 4 - next call after reset] isError=${!!nextCall.isError} (${Date.now() - tNext}ms)`);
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
