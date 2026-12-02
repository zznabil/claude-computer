param(
    [Parameter(Mandatory=$true)][ValidateSet('Create','Inspect','InspectBook','OpenDialog','CloseDialog','CloseWorkbook','Inventory','Desktop')][string]$Mode,
    [string]$Workbook,
    [string]$ExcelPath,
    [int]$ExcelPid,
    [string]$Started,
    [long]$Hwnd,
    [string]$Title,
    [string]$Proxy,
    [string]$Dialogs,
    [long]$Dialog,
    [switch]$DirectDialogOnly,
    [ValidateSet('ReplaceDialog','FormatCellsNumberDialog','DataValidation')][string]$Control,
    [ValidateSet('A1','A12')][string]$Cell
)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class ScorecardExcel {
    [DllImport("kernel32.dll", SetLastError = true)] private static extern SafeProcessHandle OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GetProcessTimes(SafeProcessHandle process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool TerminateProcess(SafeProcessHandle process, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] public static extern uint GetProcessId(SafeProcessHandle process);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern uint WaitForSingleObject(SafeProcessHandle process, uint milliseconds);

    public static SafeProcessHandle PinProcess(uint pid) {
        // SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE
        var process = OpenProcess(0x101001, false, pid);
        if (process.IsInvalid) {
            int error = Marshal.GetLastWin32Error();
            process.Dispose();
            throw new Win32Exception(error);
        }
        return process;
    }

    public static string ProcessStart(SafeProcessHandle process) {
        long created, exited, kernel, user;
        if (!GetProcessTimes(process, out created, out exited, out kernel, out user)) throw new Win32Exception();
        return DateTime.FromFileTimeUtc(created).Ticks.ToString();
    }

    public static void StopProcess(SafeProcessHandle process) {
        if (WaitForSingleObject(process, 0) == 0) return;
        if (!TerminateProcess(process, 0) && WaitForSingleObject(process, 0) != 0) throw new Win32Exception();
        if (WaitForSingleObject(process, 2000) != 0) throw new InvalidOperationException("Excel process did not exit");
    }

    [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder name, int length, out int needed);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();

    public static string InputDesktop() {
        var desktop = OpenInputDesktop(0, false, 1);
        if (desktop == IntPtr.Zero) return null;
        try {
            var name = new StringBuilder(256);
            int needed;
            return GetUserObjectInformation(desktop, 2, name, name.Capacity * 2, out needed) ? name.ToString() : null;
        } finally { CloseDesktop(desktop); }
    }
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

function OpenScratchDialog($app, $book) {
    if ($Cell) { [void]$book.Worksheets.Item(1).Range($Cell).Select() }
    [void]$app.CommandBars.ExecuteMso($Control)
    Result 'opened' ''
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

function CheckWindows($allowed, [switch]$DirectOnly) {
    $all = @(InstanceWindows)
    $root = @($all | Where-Object { $_.id -eq "$Hwnd" -and $_.kind -eq 'XLMAIN' -and $_.owner -eq '0' -and $_.title -ceq $Title })
    if ($root.Count -ne 1) { throw 'Scratch workbook HWND is missing or changed' }
    $proxyId = DialogProxy $all $root[0]
    if (!$DirectOnly -and $Proxy -ne "$proxyId") { throw 'Excel dialog owner identity changed' }
    $current = @(RelevantWindows $all $proxyId $root[0])
    foreach ($w in $current) {
        if ($w.id -eq "$Hwnd") { continue }
        if ($DirectOnly -and $w.id -ne "$Dialog") { continue }
        $known = @($allowed | Where-Object {
            $_.id -eq $w.id -and $_.owner -eq $w.owner -and $_.kind -ceq $w.kind -and
                $_.thread -eq $w.thread -and $_.title -ceq $w.title -and
                ($_.owners -join ',') -eq ($w.owners -join ',') -and
                ($w.owners -contains "$Hwnd" -or (!$DirectOnly -and $proxyId -and $_.proxy -eq $proxyId -and $w.owners -contains $proxyId))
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

function CloseScratchWorkbook($app, $book) {
    # The Workbook reference is the identity. Closing the application could
    # close a workbook that arrives after the most recent ownership check.
    if (!$app.UserControl) { $app.UserControl = $true }
    [void]$book.Close($false)
    $result = @{status='scratch-closed'; remainingWorkbooks=$null; remainingProtectedViews=$null}
    try {
        $result.remainingProtectedViews = $app.ProtectedViewWindows.Count
        $result.remainingWorkbooks = $app.Workbooks.Count
    } catch {
        # A missing count cannot authorize terminating the process.
    }
    $result
}

function CanTerminateScratchExcel($closed, $actualPid, $actualStart) {
    $closed.status -eq 'scratch-closed' -and $null -ne $closed.remainingWorkbooks -and
        $closed.remainingWorkbooks -eq 0 -and $null -ne $closed.remainingProtectedViews -and
        $closed.remainingProtectedViews -eq 0 -and $actualPid -eq $ExcelPid -and $actualStart -ceq $Started
}

function WriteScratchWorkbook {
    # Seed a minimal XLSX on disk so workbook creation needs no Excel instance.
    Add-Type -AssemblyName System.IO.Compression
    $sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
    $relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    $packageNs = 'http://schemas.openxmlformats.org/package/2006/relationships'
    $jan = foreach ($col in 'J','K','L','M','N','O','P','Q','R','S') {
        '<c r="{0}1" t="inlineStr"><is><t>Jan</t></is></c>' -f $col
    }
    $sheetXml = @"
<worksheet xmlns="$sheetNs">
  <sheetData>
    <row r="1"><c r="H1" t="inlineStr"><is><t>ExtraBold</t></is></c>$($jan -join '')</row>
    <row r="2"><c r="H2" t="inlineStr"><is><t>Bolder</t></is></c></row>
    <row r="3"><c r="H3" t="inlineStr"><is><t>Bold</t></is></c></row>
    <row r="10"><c r="B10" t="inlineStr"><is><t>x-1</t></is></c></row>
  </sheetData>
  <dataValidations count="1"><dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="A12">
    <formula1>"a,b"</formula1>
  </dataValidation></dataValidations>
</worksheet>
"@
    $parts = @{
        '[Content_Types].xml' = @'
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>
'@
        '_rels/.rels' = "<Relationships xmlns=`"$packageNs`"><Relationship Id=`"rId1`" Type=`"$relNs/officeDocument`" Target=`"xl/workbook.xml`"/></Relationships>"
        'xl/workbook.xml' = "<workbook xmlns=`"$sheetNs`" xmlns:r=`"$relNs`"><sheets><sheet name=`"Sheet1`" sheetId=`"1`" r:id=`"rId1`"/></sheets></workbook>"
        'xl/_rels/workbook.xml.rels' = "<Relationships xmlns=`"$packageNs`"><Relationship Id=`"rId1`" Type=`"$relNs/worksheet`" Target=`"worksheets/sheet1.xml`"/></Relationships>"
        'xl/worksheets/sheet1.xml' = $sheetXml
    }
    $file = [IO.File]::Open($Workbook, [IO.FileMode]::CreateNew)
    try {
        $zip = [IO.Compression.ZipArchive]::new($file, [IO.Compression.ZipArchiveMode]::Create, $true)
        try {
            foreach ($name in $parts.Keys) {
                $writer = [IO.StreamWriter]::new($zip.CreateEntry($name).Open(), [Text.UTF8Encoding]::new($false))
                try { $writer.Write($parts[$name]) } finally { $writer.Dispose() }
            }
        } finally { $zip.Dispose() }
    } finally { $file.Dispose() }
}

try {
    switch ($Mode) {
        'Desktop' {
            @{status='desktop'; name=[ScorecardExcel]::InputDesktop(); foreground=[ScorecardExcel]::GetForegroundWindow().ToInt64().ToString()} |
                ConvertTo-Json -Compress
        }
        'Inventory' {
            $processes = @(Get-CimInstance Win32_Process -Filter "Name='EXCEL.EXE' OR Name='chrome.exe' OR Name='msedge.exe' OR Name='brave.exe' OR Name='chromium.exe'")
            $fixtures = foreach ($candidate in $processes) {
                $excel = $candidate.Name -ieq 'EXCEL.EXE'
                $trackedExcel = $excel -and $ExcelPid -eq $candidate.ProcessId -and "$($candidate.CreationDate.ToUniversalTime().Ticks)" -eq $Started
                $marked = if ($excel) {
                    $candidate.CommandLine -match '(?i)[\\/]cc-scorecard-[^\\/"\s]+[\\/]scorecard-\d+\.xlsx(?:["\s]|$)'
                } else {
                    $candidate.CommandLine -match '(?i)--user-data-dir=.*?[\\/]cc-scorecard-[^\\/"\s]+[\\/]'
                }
                if (!$trackedExcel -and !$marked) { continue }
                @{
                    pid=$candidate.ProcessId
                    started=$candidate.CreationDate.ToUniversalTime().Ticks.ToString()
                    kind=$(if ($excel) { 'excel' } else { 'chromium' })
                    titles=@([ScorecardExcel]::Windows($candidate.ProcessId) | Where-Object { $_.visible -or ($_.kind -eq 'XLMAIN' -and $_.title) } | ForEach-Object { $_.title } | Sort-Object -Unique)
                }
            }
            @{status='inventory'; processes=@($fixtures | Where-Object { $null -ne $_ })} | ConvertTo-Json -Depth 4 -Compress
        }
        'Create' {
            WriteScratchWorkbook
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
                $app = $document.Application
                $book = ScratchBook $app
            }
            @{status='inspected'; windows=$current; proxy=$proxyId} | ConvertTo-Json -Compress -Depth 5
        }
        'OpenDialog' {
            [void](CheckWindows @())
            $document = [ScorecardExcel]::Document([IntPtr]$Hwnd)
            $app = $document.Application
            $book = ScratchBook $app
            OpenScratchDialog $app $book
        }
        'CloseDialog' {
            $allowed = ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Dialogs)))
            $current = @(CheckWindows $allowed -DirectOnly:$DirectDialogOnly)
            $dialogId = $Dialog.ToString()
            if ($Dialog -eq $Hwnd -or $dialogId -notin $allowed.id) { throw 'Dialog was not tracked' }
            if ($dialogId -notin $current.id) { Result 'absent' ''; break }
            # WM_CLOSE is addressed to the exact checked dialog. Never send foreground keys.
            if (![ScorecardExcel]::PostMessage([IntPtr]$Dialog, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)) {
                throw 'Could not close the tracked Excel dialog'
            }
            Result 'requested' ''
        }
        'CloseWorkbook' {
            [void](CheckWindows @())
            $process = [ScorecardExcel]::PinProcess($ExcelPid)
            try {
                $processId = [ScorecardExcel]::GetProcessId($process)
                $processStart = [ScorecardExcel]::ProcessStart($process)
                if ($processId -ne $ExcelPid -or $processStart -cne $Started) { throw 'Excel process identity changed' }
                $document = [ScorecardExcel]::Document([IntPtr]$Hwnd)
                $app = $document.Application
                $book = ScratchBook $app
                $closed = CloseScratchWorkbook $app $book
                if (CanTerminateScratchExcel $closed $processId $processStart) {
                    [ScorecardExcel]::StopProcess($process)
                    $closed.status = 'terminated'
                } else {
                    $closed.status = 'left-open'
                    $closed.reason = 'Remaining Excel workbook or protected view count is nonzero or unavailable'
                }
                $closed | ConvertTo-Json -Compress
            } finally { $process.Dispose() }
        }
    }
} catch {
    Result 'left-open' $_.Exception.Message
} finally {
    foreach ($reference in @($book, $document, $app)) {
        if ($null -ne $reference -and [Runtime.InteropServices.Marshal]::IsComObject($reference)) {
            [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($reference)
        }
    }
    # Release temporary COM wrappers from chained property calls as well.
    $book = $document = $app = $reference = $null
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
