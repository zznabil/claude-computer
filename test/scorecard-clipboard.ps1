param([string]$Marker, [uint32]$ExpectedSequence = 0)

# Inspect the clipboard and, when given our exact sequence and marker, restore an empty clipboard.
Add-Type -Name Native -Namespace Scorecard -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool OpenClipboard(IntPtr owner);
[DllImport("user32.dll")] public static extern bool CloseClipboard();
[DllImport("user32.dll")] public static extern bool EmptyClipboard();
[DllImport("user32.dll")] public static extern int CountClipboardFormats();
[DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
[DllImport("user32.dll")] public static extern IntPtr GetClipboardData(uint format);
[DllImport("kernel32.dll")] public static extern IntPtr GlobalLock(IntPtr memory);
[DllImport("kernel32.dll")] public static extern bool GlobalUnlock(IntPtr memory);
'@

$opened = $false
for ($i = 0; $i -lt 20 -and !$opened; $i++) {
    $opened = [Scorecard.Native]::OpenClipboard([IntPtr]::Zero)
    if (!$opened) { Start-Sleep -Milliseconds 15 }
}
if (!$opened) { throw 'The clipboard could not be locked' }
try {
    $sequence = [Scorecard.Native]::GetClipboardSequenceNumber()
    $formats = [Scorecard.Native]::CountClipboardFormats()
    $ownsMarker = $false
    $restored = $false
    if ($Marker) {
        $data = [Scorecard.Native]::GetClipboardData(13) # CF_UNICODETEXT
        if ($data -ne [IntPtr]::Zero) {
            $ptr = [Scorecard.Native]::GlobalLock($data)
            if ($ptr -ne [IntPtr]::Zero) {
                try { $ownsMarker = [Runtime.InteropServices.Marshal]::PtrToStringUni($ptr) -ceq $Marker }
                finally { [void][Scorecard.Native]::GlobalUnlock($data) }
            }
        }
    }
    if ($ExpectedSequence -and $ExpectedSequence -eq $sequence -and $ownsMarker) {
        $restored = [Scorecard.Native]::EmptyClipboard()
    }
    [pscustomobject]@{sequence=$sequence; formats=$formats; ownsMarker=$ownsMarker; restored=$restored} | ConvertTo-Json -Compress
} finally {
    [void][Scorecard.Native]::CloseClipboard()
}
