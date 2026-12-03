param([string]$Title, [string]$Page, [string]$Profile, [string]$Sdk, [string]$Arch)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$env:Path = (Join-Path $Sdk "runtimes/win-$Arch/native") + ';' + $env:Path
Add-Type -Path (Join-Path $Sdk 'lib/net462/Microsoft.Web.WebView2.Core.dll')
Add-Type -Path (Join-Path $Sdk 'lib/net462/Microsoft.Web.WebView2.WinForms.dll')

$form = [Windows.Forms.Form]::new()
$form.Text = $Title
$form.StartPosition = 'Manual'
$form.Location = [Drawing.Point]::new(30, 30)
$form.ClientSize = [Drawing.Size]::new(620, 360)
$web = [Microsoft.Web.WebView2.WinForms.WebView2]::new()
$settings = [Microsoft.Web.WebView2.WinForms.CoreWebView2CreationProperties]::new()
$settings.UserDataFolder = $Profile
$settings.AdditionalBrowserArguments = '--force-renderer-accessibility --enable-features=UiaProvider --disable-renderer-backgrounding --disable-backgrounding-occluded-windows'
$web.CreationProperties = $settings
$web.Dock = 'Fill'
$form.Controls.Add($web)
$web.Source = [Uri]::new($Page)
try { [Windows.Forms.Application]::Run($form) }
finally { $form.Dispose() }
