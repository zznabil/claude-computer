// Turn 9 repro: time element_press (default, select, press) on a WinForms TabItem in this session.
import { spawn } from "node:child_process";
import { startServer, textOf } from "./client.mjs";

const title = `TabBench-${process.pid}`;
const ps = `
Add-Type -AssemblyName System.Windows.Forms
$f = New-Object System.Windows.Forms.Form; $f.Text = '${title}'; $f.Width = 300; $f.Height = 200
$tc = New-Object System.Windows.Forms.TabControl; $tc.Width = 260; $tc.Height = 140
$t1 = New-Object System.Windows.Forms.TabPage; $t1.Text = 'General'
$t2 = New-Object System.Windows.Forms.TabPage; $t2.Text = 'Advanced'
$tc.TabPages.AddRange(@($t1, $t2)); $f.Controls.Add($tc)
[void]$f.ShowDialog()
`;

const child = spawn("powershell.exe", ["-NoProfile", "-STA", "-Command", ps], { stdio: "ignore" });
const s = startServer();
await s.init();
try {
	const win = JSON.parse(textOf(await s.call("list_windows", { title, wait: 8000 })))[0];
	const id = String(win.id);
	const findTab = async name => JSON.parse(textOf(await s.call("ax_find", { target: id, title: name, exact: true })))[0];
	for (const [tabName, action] of [
		["Advanced", undefined],
		["General", "select"],
		["Advanced", "press"],
		["General", "select"],
		["Advanced", undefined],
	]) {
		const el = await findTab(tabName);
		const args = action ? { ref: el.ref, action } : { ref: el.ref };
		const t0 = Date.now();
		const r = await s.call("element_press", args);
		console.log(`${tabName.padEnd(10)} action=${String(action ?? "(default)").padEnd(10)} ${String(Date.now() - t0).padStart(5)}ms  ${r.isError ? "ERR:" : "OK:"} ${textOf(r).replace(/\n/g, " | ")}`);
	}
} finally {
	s.close();
	child.kill();
}
