import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Compare the current unprotected ValuePattern. An unavailable read is distinct from a mismatch. */
export async function compareWin32Value(window, id, expected, timeout) {
	if (process.platform !== "win32" || timeout <= 0) return;
	if (!/^\d+$/.test(window.id) || !Number.isSafeInteger(window.pid) || !/^ARRAY\(-?\d+(?:, -?\d+)*\)$/.test(id)) return;
	const runtime = id.slice(6, -1);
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
		const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
		const { stdout } = await run(powershell, ["-NoProfile", "-NonInteractive", "-Command", command], {
			timeout, windowsHide: true, env: { ...process.env, PAOTUI_UIA_EXPECTED: JSON.stringify(expected) },
		});
		const comparison = stdout.trim();
		if (comparison === "match") return true;
		if (comparison === "different") return false;
	} catch {}
}
