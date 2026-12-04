import { execFile, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const run = promisify(execFile);
const powershell = () => path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const valueWatchScript = readFileSync(new URL("./win32-value-watch.ps1", import.meta.url), "utf8");

const runtimeIdText = (window, id) =>
	/^\d+$/.test(window.id) && Number.isSafeInteger(window.pid) && /^ARRAY\(-?\d+(?:, -?\d+)*\)$/.test(id)
		? id.slice(6, -1) : undefined;

/** Compare the current unprotected ValuePattern. An unavailable read is distinct from a mismatch. */
async function compareWin32Value(window, id, expected, timeout) {
	if (process.platform !== "win32" || timeout <= 0) return;
	const runtime = runtimeIdText(window, id);
	if (!runtime) return;
	const command = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]${window.id})
if (!$root -or $root.Current.ProcessId -ne ${window.pid}) { exit 1 }
$id = [int[]]@(${runtime})
$condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::RuntimeIdProperty, $id)
$node = $root.FindFirst([System.Windows.Automation.TreeScope]::Subtree, $condition)
if (!$node -or ($node.GetRuntimeId() -join ',') -cne ($id -join ',')) { exit 1 }
if ($node.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsPasswordProperty, $true) -ne $false) { exit 1 }
$value = $node.GetCurrentPropertyValue([System.Windows.Automation.ValuePattern]::ValueProperty, $true)
$expected = ConvertFrom-Json -InputObject $env:PAOTUI_UIA_EXPECTED
if ($value -is [string]) {
  if ([string]::Equals($value, $expected, [StringComparison]::Ordinal)) { 'match' } else { 'different' }
}
`;
	try {
		const { stdout } = await run(powershell(), ["-NoProfile", "-NonInteractive", "-Command", command], {
			timeout, windowsHide: true, env: { ...process.env, PAOTUI_UIA_EXPECTED: JSON.stringify(expected) },
		});
		const comparison = stdout.trim();
		if (comparison === "match") return true;
		if (comparison === "different") return false;
	} catch {}
}

/** Watch Chromium value changes and check renderer responsiveness before confirming a write. */
function watchWin32Value(window, id, expected, timeout) {
	if (process.platform !== "win32" || timeout <= 0) return;
	const runtime = runtimeIdText(window, id);
	if (!runtime) return;
	const child = spawn(powershell(), ["-NoProfile", "-Mta", "-NonInteractive", "-Command", valueWatchScript], {
		timeout, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
		env: { ...process.env, PAOTUI_UIA_EXPECTED: JSON.stringify(expected),
			PAOTUI_UIA_WINDOW_ID: String(window.id), PAOTUI_UIA_OWNER_PID: String(window.pid), PAOTUI_UIA_RUNTIME_ID: runtime },
	});
	let resolveReady;
	const ready = new Promise(resolve => { resolveReady = resolve; });
	let resolveResult;
	const result = new Promise(resolve => { resolveResult = resolve; });
	const stop = () => child.kill();
	const startup = setTimeout(stop, Math.min(2500, timeout / 2));
	const lines = createInterface({ input: child.stdout });
	lines.on("line", line => {
		if (line === "ready") {
			clearTimeout(startup);
			resolveReady(true);
		} else if (["confirmed", "unconfirmed", "reverted", "different"].includes(line)) resolveResult(line);
	});
	child.stdin.on("error", () => {});
	child.on("error", () => {});
	child.once("close", () => {
		clearTimeout(startup);
		resolveReady(false);
		resolveResult("unconfirmed");
	});
	return {
		ready,
		finish() {
			if (!child.stdin.destroyed) child.stdin.end("verify\n");
			return result;
		},
		stop,
	};
}

export const win32Values = { compare: compareWin32Value, watch: watchWin32Value };
