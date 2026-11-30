// Turn 1 dogfood script: 3 realistic agent tasks driven solely through this branch's MCP server.
// 1. WinForms form (PowerShell): fill Name, Email, check Agree, click Submit -> verify JSON state file + AX read
// 2. Notepad on a new temp file: edit text and save -> verify file content on disk + AX read
// 3. Windows Calculator: compute 123 + 456 = 579 -> verify display via AX read
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, textOf } from "./client.mjs";

const log = [];
async function call(s, name, args = {}) {
	const t0 = Date.now();
	const r = await s.call(name, args);
	const ms = Date.now() - t0;
	const txt = textOf(r);
	const entry = { name, args, ms, isError: !!r.isError, text: txt };
	log.push(entry);
	console.log(`[${ms}ms] ${name}(${JSON.stringify(args)})${r.isError ? " ERROR" : ""}`);
	const preview = txt.length > 350 ? `${txt.slice(0, 350)}... (${txt.length} chars)` : txt;
	console.log(`  -> ${preview.replace(/\n/g, " | ")}`);
	return { r, txt, ms };
}

function parseJson(txt) {
	try {
		return JSON.parse(txt);
	} catch {
		return null;
	}
}

async function task1WinForms(s) {
	console.log("\n=== TASK 1: WinForms Form ===");
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-dogfood-wf-"));
	const stateFile = path.join(tmpDir, "state.json");
	const title = `DogfoodForm-${process.pid}`;
	const psScript = `
Add-Type -AssemblyName System.Windows.Forms
$form = New-Object System.Windows.Forms.Form
$form.Text = '${title}'
$form.Width = 420; $form.Height = 260
$lbl1 = New-Object System.Windows.Forms.Label; $lbl1.Text = 'Full Name'; $lbl1.Left = 20; $lbl1.Top = 20; $lbl1.Width = 100
$tb1 = New-Object System.Windows.Forms.TextBox; $tb1.Name = 'txtName'; $tb1.AccessibleName = 'Full Name'; $tb1.Left = 130; $tb1.Top = 18; $tb1.Width = 240
$lbl2 = New-Object System.Windows.Forms.Label; $lbl2.Text = 'Email'; $lbl2.Left = 20; $lbl2.Top = 60; $lbl2.Width = 100
$tb2 = New-Object System.Windows.Forms.TextBox; $tb2.Name = 'txtEmail'; $tb2.AccessibleName = 'Email'; $tb2.Left = 130; $tb2.Top = 58; $tb2.Width = 240
$chk = New-Object System.Windows.Forms.CheckBox; $chk.Text = 'Accept Terms'; $chk.Left = 130; $chk.Top = 100; $chk.Width = 200
$btn = New-Object System.Windows.Forms.Button; $btn.Text = 'Submit Form'; $btn.Left = 130; $btn.Top = 140; $btn.Width = 120
$status = New-Object System.Windows.Forms.Label; $status.Text = 'Idle'; $status.Left = 130; $status.Top = 180; $status.Width = 240
$btn.Add_Click({
  $data = @{ name = $tb1.Text; email = $tb2.Text; accepted = $chk.Checked } | ConvertTo-Json -Compress
  Set-Content -Path '${stateFile.replace(/\\/g, "\\\\")}' -Value $data -Encoding UTF8
  $status.Text = "Saved: $($tb1.Text)"
})
$form.Controls.AddRange(@($lbl1,$tb1,$lbl2,$tb2,$chk,$btn,$status))
[void]$form.ShowDialog()
`;
	const child = spawn("powershell.exe", ["-NoProfile", "-STA", "-Command", psScript], { stdio: "ignore" });
	try {
		const lw = await call(s, "list_windows", { title, wait: 8000 });
		const wins = parseJson(lw.txt) ?? [];
		const win = wins.find(w => w.title === title);
		if (!win) throw new Error(`WinForms window ${title} not found`);
		const id = String(win.id);

		await call(s, "ax_tree", { target: id, maxDepth: 4 });
		const nameEl = await call(s, "ax_find", { target: id, title: "Full Name", role: "edit" });
		const emailEl = await call(s, "ax_find", { target: id, title: "Email", role: "edit" });
		const chkEl = await call(s, "ax_find", { target: id, title: "Accept Terms", role: "checkbox" });
		const btnEl = await call(s, "ax_find", { target: id, title: "Submit Form", role: "button" });

		const nRef = parseJson(nameEl.txt)?.[0]?.ref;
		const eRef = parseJson(emailEl.txt)?.[0]?.ref;
		const cRef = parseJson(chkEl.txt)?.[0]?.ref;
		const bRef = parseJson(btnEl.txt)?.[0]?.ref;

		if (nRef) await call(s, "element_set_value", { ref: nRef, value: "Ada Lovelace" });
		if (eRef) await call(s, "element_set_value", { ref: eRef, value: "ada@example.com" });
		if (cRef) await call(s, "element_press", { ref: cRef });
		if (bRef) await call(s, "element_press", { ref: bRef });

		const statusEl = await call(s, "ax_find", { target: id, title: "Saved: Ada Lovelace" });
		const disk = fs.existsSync(stateFile) ? fs.readFileSync(stateFile, "utf8").trim() : null;
		console.log("  INDEPENDENT VERIFY stateFile:", disk);
		const axOk = (parseJson(statusEl.txt) ?? []).some(n => n.title === "Saved: Ada Lovelace");
		return { ok: !!(disk && disk.includes("Ada Lovelace") && disk.includes("ada@example.com") && disk.includes("true") && axOk), disk, axOk };
	} finally {
		child.kill();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

async function task2Notepad(s) {
	console.log("\n=== TASK 2: Notepad Edit & Save ===");
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-dogfood-np-"));
	const file = path.join(tmpDir, `note-${process.pid}.txt`);
	fs.writeFileSync(file, "", "utf8");
	const base = path.basename(file);
	const child = spawn("notepad.exe", [file], { stdio: "ignore" });
	let npWin = null;
	try {
		const lw = await call(s, "list_windows", { title: base, wait: 8000 });
		const wins = parseJson(lw.txt) ?? [];
		npWin = wins.find(w => (w.title ?? "").includes(base));
		if (!npWin) throw new Error(`Notepad window for ${base} not found`);
		const npId = String(npWin.id);

		const editFind = await call(s, "ax_find", { target: npId, role: "edit" });
		const docRef = parseJson(editFind.txt)?.[0]?.ref;

		// Try AX route first (element_set_value) since background type_text is blocked on XAML Notepad
		if (docRef) {
			const sv = await call(s, "element_set_value", { ref: docRef, value: "Line 1: hello\nLine 2: dogfood" });
			if (sv.r.isError) {
				// Fallback: raise our own Notepad window so takeover has a foreground window, then type
				await call(s, "raise_window", { id: npId });
				await call(s, "element_click", { ref: docRef });
				await call(s, "type_text", { target: npId, text: "Line 1: hello\nLine 2: dogfood" });
			}
		}

		// Save via File menu: element_press fails on Notepad with BackgroundUnavailable ("use coordinate input instead"), so try element_click
		const fileBtn = await call(s, "ax_find", { target: npId, title: "File", exact: true });
		const fRef = parseJson(fileBtn.txt)?.[0]?.ref;
		if (fRef) {
			const fp = await call(s, "element_press", { ref: fRef });
			if (fp.r.isError) {
				await call(s, "element_click", { ref: fRef });
			}
			await new Promise(r => setTimeout(r, 400));
			const saveItem = await call(s, "ax_find", { target: npId, title: "Save", exact: true });
			const sRef = parseJson(saveItem.txt)?.[0]?.ref;
			if (sRef) {
				const sp = await call(s, "element_press", { ref: sRef });
				if (sp.r.isError) await call(s, "element_click", { ref: sRef });
			} else {
				// Maybe Save is in a popup window; check all Notepad windows or raise + ctrl+s
				await call(s, "raise_window", { id: npId });
				await call(s, "press_keys", { target: npId, keys: "ctrl+s" });
			}
		} else {
			await call(s, "press_keys", { target: npId, keys: "ctrl+s" });
		}
		await new Promise(r => setTimeout(r, 500));

		const disk = fs.readFileSync(file, "utf8");
		console.log("  INDEPENDENT VERIFY disk:", JSON.stringify(disk));
		return { ok: disk.includes("Line 1: hello") && disk.includes("Line 2: dogfood"), disk };
	} finally {
		if (npWin?.pid) {
			try { process.kill(npWin.pid); } catch {}
		}
		child.kill();
		await new Promise(r => setTimeout(r, 300));
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

async function task3Calculator(s) {
	console.log("\n=== TASK 3: Calculator ===");
	const apps = await call(s, "list_applications");
	const appList = parseJson(apps.txt) ?? [];
	const calcApp = appList.find(a => /calculator/i.test(a.name ?? "") || /calculator/i.test(a.id ?? ""));
	console.log("  list_applications match:", calcApp ?? "NONE");

	const before = parseJson((await call(s, "list_windows", { title: "Calculator" })).txt) ?? [];
	const beforeIds = new Set(before.map(w => String(w.id)));

	if (calcApp) {
		await call(s, "open_application", { id: calcApp.id ?? calcApp.name });
	} else {
		await call(s, "open_application", { id: "C:\\Windows\\System32\\calc.exe" });
	}
	let calcWin = null;
	try {
		const lw = await call(s, "list_windows", { title: "Calculator", wait: 8000 });
		const wins = parseJson(lw.txt) ?? [];
		calcWin = wins.find(w => !beforeIds.has(String(w.id))) ?? wins[0];
		if (!calcWin) throw new Error("Calculator window not found");
		const calcId = String(calcWin.id);

		const btns = await call(s, "ax_find", { target: calcId, role: "button", limit: 40 });
		const list = parseJson(btns.txt) ?? [];
		console.log("  calc button titles:", list.map(b => b.title).join(", "));
		const byTitle = (...names) => {
			for (const n of names) {
				const hit = list.find(b => b.title === n);
				if (hit) return hit.ref;
			}
			return null;
		};
		const seq = [
			["Clear", "Clear entry"],
			["One", "1"],
			["Two", "2"],
			["Three", "3"],
			["Plus", "Add"],
			["Four", "4"],
			["Five", "5"],
			["Six", "6"],
			["Equals"],
		];
		for (const names of seq) {
			const ref = byTitle(...names);
			if (!ref) {
				console.log(`  missing button: ${names.join("/")}`);
				continue;
			}
			await call(s, "element_press", { ref });
		}
		const texts = await call(s, "ax_find", { target: calcId, role: "statictext", limit: 20 });
		const textList = parseJson(texts.txt) ?? [];
		const resNode = textList.find(n => (n.title ?? "").includes("579") || (n.value ?? "").includes("579"));
		const resText = resNode ? `${resNode.title ?? ""} ${resNode.value ?? ""}`.trim() : textList.map(n => n.title).join(" | ");
		console.log("  INDEPENDENT VERIFY calc display:", resText);
		return { ok: resText.includes("579"), resText };
	} finally {
		if (calcWin?.pid) {
			try { process.kill(calcWin.pid); } catch {}
		}
	}
}

const s = startServer();
try {
	await s.init();
	const r1 = await task1WinForms(s);
	const r2 = await task2Notepad(s);
	const r3 = await task3Calculator(s);
	console.log("\n=== SUMMARY ===");
	console.log({ r1, r2, r3 });
} finally {
	s.close();
}
