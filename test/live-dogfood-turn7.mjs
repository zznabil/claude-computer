// Turn 7 dogfood: 3 new realistic tasks on our own WinForms apps via this branch's MCP server.
// 1. TreeView + ListBox selection: expand a tree node, select a child item, click Confirm -> verify state.json
// 2. Save As dialog: click Save button -> native SaveFileDialog opens -> set filename & save -> verify file on disk
// 3. Multi-tab Settings form (TabControl): General tab + Advanced tab -> set fields on both tabs -> Apply -> verify settings.json
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, textOf } from "./client.mjs";

async function call(s, name, args = {}) {
	const t0 = Date.now();
	const r = await s.call(name, args);
	const ms = Date.now() - t0;
	const txt = textOf(r);
	console.log(`[${ms}ms] ${name}(${JSON.stringify(args)})${r.isError ? " ERROR" : ""}`);
	const preview = txt.length > 260 ? `${txt.slice(0, 260)}... (${txt.length} chars)` : txt;
	console.log(`  -> ${preview.replace(/\n/g, " | ")}`);
	return { r, txt, ms };
}
const parse = txt => { try { return JSON.parse(txt); } catch { return null; } };

async function task1TreeView(s) {
	console.log("\n=== TURN 7 TASK 1: WinForms TreeView ===");
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-t7-tree-"));
	const stateFile = path.join(tmpDir, "tree.json");
	const title = `TreeApp-${process.pid}`;
	const ps = `
Add-Type -AssemblyName System.Windows.Forms
$f = New-Object System.Windows.Forms.Form; $f.Text = '${title}'; $f.Width = 360; $f.Height = 320
$tv = New-Object System.Windows.Forms.TreeView; $tv.Left = 15; $tv.Top = 15; $tv.Width = 310; $tv.Height = 190
$root = $tv.Nodes.Add('Workspace')
$src = $root.Nodes.Add('src')
[void]$src.Nodes.Add('index.mjs')
[void]$src.Nodes.Add('tools.mjs')
$root.Expand()
$btn = New-Object System.Windows.Forms.Button; $btn.Text = 'Confirm Selection'; $btn.Left = 15; $btn.Top = 220; $btn.Width = 150
$btn.Add_Click({
  $sel = if ($tv.SelectedNode) { $tv.SelectedNode.FullPath } else { '' }
  Set-Content -Path '${stateFile.replace(/\\/g, "\\\\")}' -Value (@{ selected = $sel } | ConvertTo-Json -Compress) -Encoding UTF8
})
$f.Controls.AddRange(@($tv, $btn))
[void]$f.ShowDialog()
`;
	const child = spawn("powershell.exe", ["-NoProfile", "-STA", "-Command", ps], { stdio: "ignore" });
	try {
		const win = (parse((await call(s, "list_windows", { title, wait: 8000 })).txt) ?? []).find(w => w.title === title);
		const id = String(win.id);
		await call(s, "ax_tree", { target: id, maxDepth: 5 });
		// Expand 'src' node
		const srcNode = parse((await call(s, "ax_find", { target: id, title: "src", exact: true })).txt)?.[0];
		if (srcNode?.ref) {
			await call(s, "element_press", { ref: srcNode.ref });
			// Check if tools.mjs is now visible; if not, double-click src
			let toolsNode = parse((await call(s, "ax_find", { target: id, title: "tools.mjs", exact: true })).txt)?.[0];
			if (!toolsNode) {
				await call(s, "element_click", { ref: srcNode.ref, clicks: 2 });
				toolsNode = parse((await call(s, "ax_find", { target: id, title: "tools.mjs", exact: true })).txt)?.[0];
			}
			if (toolsNode?.ref) {
				await call(s, "element_click", { ref: toolsNode.ref });
			}
		}
		const btn = parse((await call(s, "ax_find", { target: id, title: "Confirm Selection", role: "button" })).txt)?.[0];
		if (btn?.ref) await call(s, "element_press", { ref: btn.ref });
		const disk = fs.existsSync(stateFile) ? fs.readFileSync(stateFile, "utf8").trim() : null;
		console.log("  INDEPENDENT VERIFY:", disk);
		return { ok: !!(disk && disk.includes("tools.mjs")), disk };
	} finally {
		child.kill();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

async function task2SaveAs(s) {
	console.log("\n=== TURN 7 TASK 2: WinForms Save As Dialog ===");
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-t7-save-"));
	const outPath = path.join(tmpDir, "exported.txt");
	const title = `SaveApp-${process.pid}`;
	const ps = `
Add-Type -AssemblyName System.Windows.Forms
$f = New-Object System.Windows.Forms.Form; $f.Text = '${title}'; $f.Width = 300; $f.Height = 160
$btn = New-Object System.Windows.Forms.Button; $btn.Text = 'Save As...'; $btn.Left = 20; $btn.Top = 20; $btn.Width = 120
$btn.Add_Click({
  $dlg = New-Object System.Windows.Forms.SaveFileDialog
  $dlg.Title = 'Export Report'
  $dlg.Filter = 'Text Files (*.txt)|*.txt'
  if ($dlg.ShowDialog() -eq 'OK') {
    Set-Content -Path $dlg.FileName -Value 'hello from Save As' -Encoding UTF8
  }
})
$f.Controls.Add($btn)
[void]$f.ShowDialog()
`;
	const child = spawn("powershell.exe", ["-NoProfile", "-STA", "-Command", ps], { stdio: "ignore" });
	try {
		const win = (parse((await call(s, "list_windows", { title, wait: 8000 })).txt) ?? []).find(w => w.title === title);
		const id = String(win.id);
		const btn = parse((await call(s, "ax_find", { target: id, title: "Save As...", role: "button" })).txt)?.[0];
		const pressRes = await call(s, "element_press", { ref: btn.ref });
		const dlg = (parse((await call(s, "list_windows", { title: "Export Report", wait: 5000 })).txt) ?? [])[0];
		if (!dlg) throw new Error("Save As dialog not found");
		const dlgId = String(dlg.id);
		const fileEdit = parse((await call(s, "ax_find", { target: dlgId, title: "File name:", role: "edit" })).txt)?.[0];
		if (fileEdit?.ref) await call(s, "element_set_value", { ref: fileEdit.ref, value: outPath });
		const saveBtn = parse((await call(s, "ax_find", { target: dlgId, title: "Save", role: "button", exact: true })).txt)?.[0];
		if (saveBtn?.ref) await call(s, "element_press", { ref: saveBtn.ref });
		await new Promise(r => setTimeout(r, 400));
		const disk = fs.existsSync(outPath) ? fs.readFileSync(outPath, "utf8").trim() : null;
		console.log("  INDEPENDENT VERIFY:", disk);
		return { ok: disk === "hello from Save As", disk, pressReply: pressRes.txt };
	} finally {
		child.kill();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

async function task3SettingsTabs(s) {
	console.log("\n=== TURN 7 TASK 3: Multi-tab Settings Form ===");
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-t7-tabs-"));
	const stateFile = path.join(tmpDir, "settings.json");
	const title = `SettingsApp-${process.pid}`;
	const ps = `
Add-Type -AssemblyName System.Windows.Forms
$f = New-Object System.Windows.Forms.Form; $f.Text = '${title}'; $f.Width = 400; $f.Height = 280
$tc = New-Object System.Windows.Forms.TabControl; $tc.Left = 15; $tc.Top = 15; $tc.Width = 355; $tc.Height = 175
$t1 = New-Object System.Windows.Forms.TabPage; $t1.Text = 'General'
$tb1 = New-Object System.Windows.Forms.TextBox; $tb1.AccessibleName = 'Profile Name'; $tb1.Left = 15; $tb1.Top = 20; $tb1.Width = 200
$t1.Controls.Add($tb1)
$t2 = New-Object System.Windows.Forms.TabPage; $t2.Text = 'Advanced'
$chk = New-Object System.Windows.Forms.CheckBox; $chk.Text = 'Enable Telemetry'; $chk.Left = 15; $chk.Top = 20; $chk.Width = 200
$tb2 = New-Object System.Windows.Forms.TextBox; $tb2.AccessibleName = 'Port'; $tb2.Left = 15; $tb2.Top = 55; $tb2.Width = 100
$t2.Controls.AddRange(@($chk, $tb2))
$tc.TabPages.AddRange(@($t1, $t2))
$btn = New-Object System.Windows.Forms.Button; $btn.Text = 'Apply'; $btn.Left = 15; $btn.Top = 200; $btn.Width = 100
$btn.Add_Click({
  $data = @{ profile = $tb1.Text; telemetry = $chk.Checked; port = $tb2.Text } | ConvertTo-Json -Compress
  Set-Content -Path '${stateFile.replace(/\\/g, "\\\\")}' -Value $data -Encoding UTF8
})
$f.Controls.AddRange(@($tc, $btn))
[void]$f.ShowDialog()
`;
	const child = spawn("powershell.exe", ["-NoProfile", "-STA", "-Command", ps], { stdio: "ignore" });
	try {
		const win = (parse((await call(s, "list_windows", { title, wait: 8000 })).txt) ?? []).find(w => w.title === title);
		const id = String(win.id);
		const pEdit = parse((await call(s, "ax_find", { target: id, title: "Profile Name", role: "edit" })).txt)?.[0];
		if (pEdit?.ref) await call(s, "element_set_value", { ref: pEdit.ref, value: "Work" });
		const advTab = parse((await call(s, "ax_find", { target: id, title: "Advanced", exact: true })).txt)?.[0];
		if (advTab?.ref) {
			const r = await call(s, "element_press", { ref: advTab.ref });
			if (r.r.isError) await call(s, "element_click", { ref: advTab.ref });
		}
		const chk = parse((await call(s, "ax_find", { target: id, title: "Enable Telemetry", role: "checkbox" })).txt)?.[0];
		if (chk?.ref) await call(s, "element_press", { ref: chk.ref });
		const portEdit = parse((await call(s, "ax_find", { target: id, title: "Port", role: "edit" })).txt)?.[0];
		if (portEdit?.ref) await call(s, "element_set_value", { ref: portEdit.ref, value: "8080" });
		const applyBtn = parse((await call(s, "ax_find", { target: id, title: "Apply", role: "button" })).txt)?.[0];
		if (applyBtn?.ref) await call(s, "element_press", { ref: applyBtn.ref });
		const disk = fs.existsSync(stateFile) ? fs.readFileSync(stateFile, "utf8").trim() : null;
		console.log("  INDEPENDENT VERIFY:", disk);
		return { ok: !!(disk && disk.includes("Work") && disk.includes("true") && disk.includes("8080")), disk };
	} finally {
		child.kill();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

const s = startServer();
try {
	await s.init();
	const r1 = await task1TreeView(s);
	const r2 = await task2SaveAs(s);
	const r3 = await task3SettingsTabs(s);
	console.log("\n=== TURN 7 SUMMARY ===");
	console.log({ r1, r2, r3 });
} finally {
	s.close();
}
