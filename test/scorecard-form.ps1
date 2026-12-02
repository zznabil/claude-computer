param([string]$Title, [switch]$WatchClicks)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$form = New-Object Windows.Forms.Form
$form.Text = $Title
$form.ClientSize = New-Object Drawing.Size(960, 540)
$form.StartPosition = 'CenterScreen'
$form.AutoScaleMode = 'None'
$form.BackColor = [Drawing.Color]::Navy

$patch = New-Object Windows.Forms.Button
$patch.Text = 'Change patch'
$patch.Location = New-Object Drawing.Point(70, 100)
$patch.Size = New-Object Drawing.Size(110, 45)
$patch.BackColor = [Drawing.Color]::White
$patch.UseVisualStyleBackColor = $false
$patch.Add_Click({ $patch.BackColor = if ($patch.BackColor -eq [Drawing.Color]::White) { [Drawing.Color]::Yellow } else { [Drawing.Color]::White } })
[void]$form.Controls.Add($patch)

$status = New-Object Windows.Forms.Label
$status.Text = 'Untouched'
$status.Location = New-Object Drawing.Point(210, 100)
$status.Size = New-Object Drawing.Size(200, 30)
$status.BackColor = [Drawing.Color]::White
[void]$form.Controls.Add($status)
if ($WatchClicks) {
    $script:clicks = 0
    $status.Text = 'Sibling clicks: 0'
    $patch.Add_Click({ $status.Text = 'Sibling clicks: ' + (++$script:clicks) })
}
$menu = New-Object Windows.Forms.MenuStrip
$file = $menu.Items.Add('Fixture')
$mark = $file.DropDownItems.Add('Mark fixture')
$mark.Add_Click({ $status.Text = 'Menu selected' })
[void]$form.Controls.Add($menu)
$form.MainMenuStrip = $menu

$list = New-Object Windows.Forms.Panel
$list.Location = New-Object Drawing.Point(20, 160)
$list.Size = New-Object Drawing.Size(920, 355)
$list.AutoScroll = $true
for ($i = 0; $i -lt 150; $i++) {
    $item = New-Object Windows.Forms.CheckBox
    $item.Text = "Calibration row $i with a unique detailed label for accessibility frame encoding and readback"
    $item.Location = New-Object Drawing.Point(0, ($i * 20))
    $item.Size = New-Object Drawing.Size(850, 20)
    [void]$list.Controls.Add($item)
}
[void]$form.Controls.Add($list)
[void]$form.ShowDialog()
