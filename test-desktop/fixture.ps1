# Harmless WinForms fixture for exercising desktop_* tools on Windows.
# Holds no files and no network access. It shows a text box, a checkbox, a
# button and a status label. Clicking the button copies the text box value
# into the label as "Hello, <name>!".
# Usage:  powershell -NoProfile -ExecutionPolicy Bypass -File fixture.ps1
param([string]$Title = 'Claude Eye Desktop Fixture')

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$form = New-Object System.Windows.Forms.Form
$form.Text = $Title
$form.Size = New-Object System.Drawing.Size(420, 240)
$form.StartPosition = 'CenterScreen'

$nameLabel = New-Object System.Windows.Forms.Label
$nameLabel.Text = 'Name:'
$nameLabel.Location = New-Object System.Drawing.Point(16, 20)
$nameLabel.AutoSize = $true

$nameBox = New-Object System.Windows.Forms.TextBox
$nameBox.Name = 'nameBox'
$nameBox.AccessibleName = 'Name'
$nameBox.Location = New-Object System.Drawing.Point(80, 16)
$nameBox.Width = 300

$agree = New-Object System.Windows.Forms.CheckBox
$agree.Name = 'agreeBox'
$agree.Text = 'Shout'
$agree.Location = New-Object System.Drawing.Point(80, 50)
$agree.AutoSize = $true

$greet = New-Object System.Windows.Forms.Button
$greet.Name = 'greetButton'
$greet.Text = 'Greet'
$greet.Location = New-Object System.Drawing.Point(80, 84)

$status = New-Object System.Windows.Forms.Label
$status.Name = 'statusLabel'
$status.Text = 'Waiting'
$status.Location = New-Object System.Drawing.Point(80, 124)
$status.AutoSize = $true

$greet.Add_Click({
  $msg = "Hello, $($nameBox.Text)!"
  if ($agree.Checked) { $msg = $msg.ToUpper() }
  $status.Text = $msg
})

$form.Controls.AddRange(@($nameLabel, $nameBox, $agree, $greet, $status))
[void]$form.ShowDialog()
