param(
    [Parameter(Mandatory=$true)][ValidateSet('Create','Inspect','InspectBook','OpenDialog','CloseDialog','Quit')][string]$Mode,
    [string]$Workbook,
    [string]$ExcelPath,
    [int]$ExcelPid,
    [string]$Started,
    [long]$Hwnd,
    [string]$Title,
    [string]$Proxy,
    [string]$Dialogs,
    [long]$Dialog,
    [ValidateSet('ReplaceDialog','FormatCellsNumberDialog','DataValidation')][string]$Control,
    [ValidateSet('A1','A12')][string]$Cell
)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class ScorecardExcel {
    public delegate bool Visit(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll")] public static extern bool EnumWindows(Visit visit, IntPtr data);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, Visit visit, IntPtr data);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint relationship);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] public static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int length);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd, StringBuilder name, int length);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wparam, IntPtr lparam);
    [DllImport("oleacc.dll")] private static extern int AccessibleObjectFromWindow(IntPtr hwnd, uint id, ref Guid iid,
        [MarshalAs(UnmanagedType.IDispatch)] out object result);

    public sealed class Window {
        public string id, owner, kind, title;
        public string[] owners;
        public uint thread;
        public bool visible, tool;
    }

    private static string[] Owners(IntPtr hwnd) {
        var owners = new List<string>();
        for (var owner = GetWindow(hwnd, 4); owner != IntPtr.Zero && owners.Count < 16; owner = GetWindow(owner, 4))
            owners.Add(owner.ToInt64().ToString());
        return owners.ToArray();
    }

    private static string ClassOf(IntPtr hwnd) {
        var name = new StringBuilder(256);
        GetClassName(hwnd, name, name.Capacity);
        return name.ToString();
    }

    public static Window[] Windows(uint pid) {
        var windows = new List<Window>();
        if (!EnumWindows((hwnd, unused) => {
            uint process;
            uint thread = GetWindowThreadProcessId(hwnd, out process);
            if (process != pid) return true;
            var title = new StringBuilder(4096);
            GetWindowText(hwnd, title, title.Capacity);
            windows.Add(new Window {
                id = hwnd.ToInt64().ToString(), owner = GetWindow(hwnd, 4).ToInt64().ToString(),
                owners = Owners(hwnd), kind = ClassOf(hwnd), title = title.ToString(), thread = thread,
                visible = IsWindowVisible(hwnd), tool = (GetWindowLong(hwnd, -20) & 0x80) != 0
            });
            return true;
        }, IntPtr.Zero)) throw new InvalidOperationException("EnumWindows failed");
        return windows.ToArray();
    }

    public static object Document(IntPtr hwnd) {
        IntPtr pane = IntPtr.Zero;
        EnumChildWindows(hwnd, (child, unused) => {
            if (ClassOf(child) != "EXCEL7" || !IsWindowVisible(child)) return true;
            pane = child;
            return false;
        }, IntPtr.Zero);
        if (pane == IntPtr.Zero) throw new InvalidOperationException("Excel document pane unavailable");
        Guid dispatch = new Guid("00020400-0000-0000-C000-000000000046");
        object result;
        Marshal.ThrowExceptionForHR(AccessibleObjectFromWindow(pane, 0xFFFFFFF0u, ref dispatch, out result));
        return result;
    }
}
'@

function Result($status, $reason) {
    @{status=$status; reason=$reason} | ConvertTo-Json -Compress
}

function ProcessStamp($pidValue) {
    (Get-Process -Id $pidValue -ErrorAction Stop).StartTime.ToUniversalTime().Ticks.ToString()
}

function InstanceWindows {
    if ((ProcessStamp $ExcelPid) -ne $Started) { throw 'Excel process identity changed' }
    [ScorecardExcel]::Windows($ExcelPid)
}

function RelevantWindows($all, $proxyId, $root) {
    # Include hidden workbook HWNDs. Only the verified untitled XLMAIN proxy
    # can be excluded along with the invisible system message windows.
    $all | Where-Object {
        if ($_.kind -eq 'XLMAIN') { return $_.id -ne $proxyId }
        # Excel can leave this unnamed ribbon tool window on the scratch book.
        # It is part of the fixture's chrome and receives no cleanup input.
        $ribbonTool = $_.tool -and $_.kind -ceq 'Net UI Tool Window' -and !$_.title -and
            $_.owner -eq $root.id -and $_.thread -eq $root.thread
        $_.visible -and !$ribbonTool
    }
}

function DialogProxy($all, $root) {
    # Excel routes some dialogs through a hidden application window. Accept only
    # the unique, pre-existing, untitled XLMAIN on the scratch workbook's thread.
    $proxy = @($all | Where-Object { !$_.visible -and !$_.title -and $_.kind -eq 'XLMAIN' -and $_.owner -eq '0' -and $_.thread -eq $root.thread })
    if ($proxy.Count -eq 1) { $proxy[0].id }
}

function CheckWindows($allowed) {
    $all = @(InstanceWindows)
    $root = @($all | Where-Object { $_.id -eq "$Hwnd" -and $_.kind -eq 'XLMAIN' -and $_.owner -eq '0' -and $_.title -ceq $Title })
    if ($root.Count -ne 1) { throw 'Scratch workbook HWND is missing or changed' }
    $proxyId = DialogProxy $all $root[0]
    if ($Proxy -ne "$proxyId") { throw 'Excel dialog owner identity changed' }
    $current = @(RelevantWindows $all $proxyId $root[0])
    foreach ($w in $current) {
        if ($w.id -eq "$Hwnd") { continue }
        $known = @($allowed | Where-Object {
            $_.id -eq $w.id -and $_.owner -eq $w.owner -and $_.kind -ceq $w.kind -and
                $_.thread -eq $w.thread -and $_.title -ceq $w.title -and
                ($_.owners -join ',') -eq ($w.owners -join ',') -and
                ($w.owners -contains "$Hwnd" -or ($proxyId -and $_.proxy -eq $proxyId -and $w.owners -contains $proxyId))
        })
        if ($known.Count -ne 1) { throw "Unknown Excel window in scratch process (HWND $($w.id), class $($w.kind), owner $($w.owner))" }
    }
    $current
}

function ScratchBook($app) {
    if ($null -eq $app -or !$app.Hwnd) { throw 'Excel COM could not verify the active workbook window' }
    if ($app.Workbooks.Count -ne 1 -or $app.ProtectedViewWindows.Count -ne 0 -or "$($app.Hwnd)" -ne "$Hwnd") {
        throw 'Excel has an unknown workbook, protected view or active window'
    }
    $book = $app.Workbooks.Item(1)
    if ($book.Windows.Count -ne 1 -or $book.FullName -ine $Workbook) {
        throw 'Excel workbook path or window count changed'
    }
    return ,$book
}

try {
    switch ($Mode) {
        'Create' {
            $existing = @(Get-Process -Name EXCEL -ErrorAction SilentlyContinue | ForEach-Object Id)
            $app = New-Object -ComObject Excel.Application
            [uint32]$ownerPid = 0
            [void][ScorecardExcel]::GetWindowThreadProcessId([IntPtr]$app.Hwnd, [ref]$ownerPid)
            if (!$ownerPid -or $existing -contains $ownerPid -or $app.Workbooks.Count -ne 0 -or $app.ProtectedViewWindows.Count -ne 0) {
                throw 'Could not verify a fresh Excel instance'
            }
            $book = $app.Workbooks.Add()
            $sheet = $book.Worksheets.Item(1)
            $sheet.Range('H1').Value2 = 'ExtraBold'
            $sheet.Range('H2').Value2 = 'Bolder'
            $sheet.Range('H3').Value2 = 'Bold'
            $sheet.Range('B10').Value2 = 'x-1'
            foreach ($column in 'J','K','L','M','N','O','P','Q','R','S') { $sheet.Range("${column}1").Value2 = 'Jan' }
            $sheet.Range('A12').Validation.Add(3,1,1,'a,b')
            $book.SaveAs($Workbook, 51)
            $Hwnd = $app.Hwnd
            $book = ScratchBook $app
            if (!$book.Saved -or !$app.DisplayAlerts) { throw 'Scratch workbook is unsaved or Excel alerts are disabled' }
            $app.Quit()
            $process = Start-Process -FilePath $ExcelPath -ArgumentList '/x', ("`"$Workbook`"") -PassThru
            @{status='created'; pid=$process.Id; started=$process.StartTime.ToUniversalTime().Ticks.ToString()} | ConvertTo-Json -Compress
        }
        { $_ -in 'Inspect','InspectBook' } {
            $all = @(InstanceWindows)
            $root = $all | Where-Object id -eq "$Hwnd"
            $proxyId = DialogProxy $all $root
            if ($Proxy -and $Proxy -ne "$proxyId") { throw 'Excel dialog owner identity changed' }
            $current = @(RelevantWindows $all $proxyId $root)
            if ($Mode -eq 'InspectBook') {
                if ($current.Count -ne 1 -or !$root -or $root.title -cne $Title) { throw 'Excel has an unknown window before opening a dialog' }
                $document = [ScorecardExcel]::Document([IntPtr]$Hwnd)
                [void](ScratchBook $document.Application)
            }
            @{status='inspected'; windows=$current; proxy=$proxyId} | ConvertTo-Json -Compress -Depth 5
        }
        'OpenDialog' {
            [void](CheckWindows @())
            $document = [ScorecardExcel]::Document([IntPtr]$Hwnd)
            $app = $document.Application
            $book = ScratchBook $app
            if ($Cell) { $book.Worksheets.Item(1).Range($Cell).Select() }
            $app.CommandBars.ExecuteMso($Control)
            Result 'opened' ''
        }
        'CloseDialog' {
            $allowed = ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Dialogs)))
            $current = @(CheckWindows $allowed)
            $dialogId = $Dialog.ToString()
            if ($Dialog -eq $Hwnd -or $dialogId -notin $allowed.id) { throw 'Dialog was not tracked' }
            if ($dialogId -notin $current.id) { Result 'absent' ''; break }
            # WM_CLOSE is addressed to the exact checked dialog. Never send foreground keys.
            if (![ScorecardExcel]::PostMessage([IntPtr]$Dialog, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)) {
                throw 'Could not close the tracked Excel dialog'
            }
            Result 'requested' ''
        }
        'Quit' {
            [void](CheckWindows @())
            $document = [ScorecardExcel]::Document([IntPtr]$Hwnd)
            $app = $document.Application
            $book = ScratchBook $app
            if (!$book.Saved) { $book.Save() }
            $book = ScratchBook $app
            [void](CheckWindows @())
            if (!$book.Saved -or !$app.DisplayAlerts) { throw 'Scratch workbook is unsaved or Excel alerts are disabled' }
            # Preserve normal Excel prompts if the instance changes after the ownership checks.
            $app.Quit()
            Result 'quit' ''
        }
    }
} catch {
    Result 'left-open' $_.Exception.Message
}
