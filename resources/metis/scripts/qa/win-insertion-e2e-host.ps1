#Requires -Version 5.1
<#
.SYNOPSIS
  Minimal WinForms host for the real-desktop Windows insertion E2E driver.
.DESCRIPTION
  Exposes named single-line, multi-line, password and PIN fields to UI Automation. A private temporary-file channel
  lets the driver read the host controls' actual Text values without putting them in receipts or logs. The password
  value is never returned; only its length is reported so the secure-field case can prove it stayed empty.
.PARAMETER ChannelPath
  Per-process temporary directory used for state requests and responses.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$ChannelPath
)

$ErrorActionPreference = 'Stop'
try {
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$channel = [System.IO.Path]::GetFullPath($ChannelPath)
[void][System.IO.Directory]::CreateDirectory($channel)
$requestPath = Join-Path $channel 'request.json'
$responsePath = Join-Path $channel 'response.json'

$form = New-Object System.Windows.Forms.Form
$form.Text = 'Metis G24 E2E synthetic host'
$form.Name = 'metisG24E2EHost'
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$form.Size = New-Object System.Drawing.Size(600, 420)
$form.MinimumSize = New-Object System.Drawing.Size(520, 360)

$layout = New-Object System.Windows.Forms.TableLayoutPanel
$layout.Dock = [System.Windows.Forms.DockStyle]::Fill
$layout.ColumnCount = 1
$layout.RowCount = 8
$layout.Padding = New-Object System.Windows.Forms.Padding(16)
$layout.AutoScroll = $true
[void]$form.Controls.Add($layout)

function New-LabeledTextBox {
  param(
    [System.Windows.Forms.TableLayoutPanel]$Parent,
    [string]$LabelText,
    [string]$ControlName,
    [string]$AccessibleName,
    [bool]$Multiline = $false,
    [bool]$Password = $false
  )

  $label = New-Object System.Windows.Forms.Label
  $label.Text = $LabelText
  $label.Name = $ControlName + 'Label'
  $label.AutoSize = $true
  $label.Margin = New-Object System.Windows.Forms.Padding(3, 8, 3, 3)
  [void]$Parent.Controls.Add($label)

  $box = New-Object System.Windows.Forms.TextBox
  $box.Name = $ControlName
  $box.AccessibleName = $AccessibleName
  $box.Dock = [System.Windows.Forms.DockStyle]::Top
  $box.Margin = New-Object System.Windows.Forms.Padding(3, 3, 3, 8)
  $box.Multiline = $Multiline
  if ($Multiline) { $box.Height = 64 }
  if ($Password) { $box.UseSystemPasswordChar = $true }
  [void]$Parent.Controls.Add($box)
  return $box
}

$singleLine = New-LabeledTextBox -Parent $layout -LabelText 'Single line' -ControlName 'singleLineBox' -AccessibleName 'E2E single-line'
$multiLine = New-LabeledTextBox -Parent $layout -LabelText 'Multi-line' -ControlName 'multiLineBox' -AccessibleName 'E2E multi-line' -Multiline $true
$password = New-LabeledTextBox -Parent $layout -LabelText 'Password' -ControlName 'passwordBox' -AccessibleName 'Password' -Password $true
$pin = New-LabeledTextBox -Parent $layout -LabelText 'PIN' -ControlName 'pinBox' -AccessibleName 'PIN'

$channelState = [pscustomobject]@{ LastRequestId = '' }
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 100
$timer.Add_Tick(({
  try {
    if (-not [System.IO.File]::Exists($requestPath)) { return }
    $request = [System.IO.File]::ReadAllText($requestPath) | ConvertFrom-Json
    if ($null -eq $request -or [string]::IsNullOrWhiteSpace([string]$request.id)) { return }
    if ([string]$request.id -eq $channelState.LastRequestId) { return }

    # Optional fixture control from the driver: focus a real control inside this process, optionally pre-fill it.
    $focusName = ''
    $setText = ''
    if ($null -ne $request.PSObject.Properties['focus']) { $focusName = [string]$request.focus }
    if ($null -ne $request.PSObject.Properties['setText']) { $setText = [string]$request.setText }
    $focused = ''
    if (-not [string]::IsNullOrEmpty($focusName)) {
      $target = $null
      foreach ($candidate in @($singleLine, $multiLine, $password, $pin)) { if ($candidate.Name -eq $focusName) { $target = $candidate } }
      if ($null -ne $target) {
        $form.Activate()
        if (-not [string]::IsNullOrEmpty($setText)) { $target.Text = $setText }
        [void]$target.Focus()
        $target.Select($target.TextLength, 0)
        $focused = $focusName
      }
    }
    $snapshot = [ordered]@{
      id = [string]$request.id
      focused = $focused
      singleLine = [string]$singleLine.Text
      multiLine = [string]$multiLine.Text
      passwordLength = [int]$password.Text.Length
      pin = [string]$pin.Text
    }
    $json = ConvertTo-Json -InputObject $snapshot -Compress -Depth 4
    $temporary = $responsePath + '.tmp'
    [System.IO.File]::WriteAllText($temporary, $json, [System.Text.UTF8Encoding]::new($false))
    if ([System.IO.File]::Exists($responsePath)) { [System.IO.File]::Delete($responsePath) }
    [System.IO.File]::Move($temporary, $responsePath)
    $channelState.LastRequestId = [string]$request.id
  } catch {
    # A transient partial request is retried on the next timer tick; diagnostics never include control contents.
  }
}).GetNewClosure())

$form.Add_Shown(({
  $form.Activate()
  $singleLine.Focus() | Out-Null
  $singleLine.Select($singleLine.TextLength, 0)
}).GetNewClosure())

$timer.Start()
try {
  [System.Windows.Forms.Application]::EnableVisualStyles()
  [System.Windows.Forms.Application]::Run($form)
} finally {
  $timer.Stop()
  $timer.Dispose()
  $form.Dispose()
}
} catch {
  # Content-free startup diagnostics for the driver: exception type, line and message only.
  try {
    $line = [int]$_.InvocationInfo.ScriptLineNumber
    $text = $_.Exception.GetType().Name + ' line ' + $line + ': ' + $_.Exception.Message
    [System.IO.Directory]::CreateDirectory($ChannelPath) | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $ChannelPath 'host-error.txt'), $text, [System.Text.UTF8Encoding]::new($false))
  } catch { }
  exit 3
}
