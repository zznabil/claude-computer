// Turn 5 benchmark: measure ax_find / ax_tree latency on a 250-control WinForms window.
import { spawn } from "node:child_process";
import { startServer, textOf } from "./client.mjs";

const title = `BenchForm-${process.pid}`;
const ps = `
Add-Type -AssemblyName System.Windows.Forms
$f = New-Object System.Windows.Forms.Form
$f.Text = '${title}'; $f.Width = 600; $f.Height = 600
for ($i = 0; $i -lt 250; $i++) {
  $b = New-Object System.Windows.Forms.Button
  $b.Text = if ($i -eq 10) { 'Bold' } elseif ($i -lt 50) { 'ExtraBold ' + $i } else { 'Item ' + $i }
  $b.Left = ($i % 10) * 55; $b.Top = [math]::Floor($i / 10) * 22; $b.Width = 50; $b.Height = 20
  $f.Controls.Add($b)
}
[void]$f.ShowDialog()
`;

const child = spawn("powershell.exe", ["-NoProfile", "-STA", "-Command", ps], { stdio: "ignore" });
const s = startServer();
await s.init();
try {
	const win = JSON.parse(textOf(await s.call("list_windows", { title, wait: 8000 })))[0];
	const id = String(win.id);
	const bench = async (label, fn) => {
		const times = [];
		let lastCount = 0;
		for (let i = 0; i < 5; i++) {
			const t0 = Date.now();
			const r = await fn();
			times.push(Date.now() - t0);
			try { lastCount = JSON.parse(textOf(r)).length; } catch { lastCount = textOf(r).length; }
		}
		const sorted = [...times].sort((a, b) => a - b);
		console.log(`${label.padEnd(36)} p50=${String(sorted[2]).padStart(4)}ms  p95=${String(sorted[4]).padStart(4)}ms  all=[${times.join(",")}]  res=${lastCount}`);
	};
	await bench("ax_tree(maxDepth:3)", () => s.call("ax_tree", { target: id, maxDepth: 3 }));
	await bench("ax_find(title:Bold, limit:5)", () => s.call("ax_find", { target: id, title: "Bold", limit: 5 }));
	await bench("ax_find(title:Bold, exact:true)", () => s.call("ax_find", { target: id, title: "Bold", exact: true }));
	await bench("ax_find(title:NoSuchControl)", () => s.call("ax_find", { target: id, title: "NoSuchControl" }));
	await bench("ax_find(value:NoSuchValue)", () => s.call("ax_find", { target: id, value: "NoSuchValue" }));
	await bench("ax_find(role:button, limit:5)", () => s.call("ax_find", { target: id, role: "button", limit: 5 }));
} finally {
	s.close();
	child.kill();
}
