#Requires -Version 5.1
<#
.SYNOPSIS
  Content-free UI Automation probe used by the Windows insertion E2E driver for diagnostics only.
.DESCRIPTION
  Lists the control types, class names and supported text patterns of a target process's windows, without reading
  any element name or value. -Mode providers additionally loads the managed client-side Win32 proxy providers so the
  driver can tell whether classic Win32 controls are only classified correctly with them.
#>
[CmdletBinding()]
param(
  [int]$TargetPid = 0,
  [ValidateSet('plain', 'providers', 'stdin')][string]$Mode = 'plain'
)
$ErrorActionPreference = 'Stop'
if ($Mode -eq 'stdin') {
  # Mirrors the helper's request parsing and validity clauses and reports shapes only, never values.
  try {
    $utf8 = New-Object System.Text.UTF8Encoding $false
    $memory = New-Object System.IO.MemoryStream
    [Console]::OpenStandardInput().CopyTo($memory)
    $rawBytes = $memory.ToArray()
    $raw = $utf8.GetString($rawBytes)
    $report = [ordered]@{ mode = 'stdin'; byteLength = $rawBytes.Length; firstBytes = @($rawBytes | Select-Object -First 4 | ForEach-Object { [int]$_ }); rawLength = $raw.Length; firstCodes = @($raw.ToCharArray() | Select-Object -First 3 | ForEach-Object { [int]$_ }) }
    $req = $null
    try { $req = $raw | ConvertFrom-Json } catch { $report['parseError'] = $_.Exception.GetType().Name }
    if ($null -ne $req) {
      $names = @($req.PSObject.Properties.Name)
      $report['names'] = $names
      $report['types'] = @($req.PSObject.Properties | ForEach-Object { $_.Name + ':' + $(if ($null -eq $_.Value) { 'null' } else { $_.Value.GetType().Name }) })
      $report['textIsString'] = ($req.text -is [string])
      $report['windowIdIsString'] = ($req.windowId -is [string])
      $report['tokenIsString'] = ($req.token -is [string])
      $report['hashIsString'] = ($req.valueHash -is [string])
      $report['hashMatch'] = ($req.valueHash -match '^[0-9a-f]{64}$')
      $report['tokenMatch'] = ($req.token -match '^[A-Za-z0-9_.:@-]{1,160}$')
      $report['windowMatch'] = ($req.windowId -match '^[A-Za-z0-9_.:@-]{1,160}$')
      $report['textLen'] = $req.text.Length
      $report['numbers'] = [ordered]@{ pid = [int]$req.pid; start = [long]$req.processStartMs; len = [int]$req.valueLength; loc = [int]$req.selectionLocation; sel = [int]$req.selectionLength }
    }
    Write-Output (ConvertTo-Json -InputObject $report -Compress -Depth 5)
  } catch {
    Write-Output (ConvertTo-Json -InputObject ([ordered]@{ mode = 'stdin'; error = ($_.Exception.GetType().Name + ' line ' + $_.InvocationInfo.ScriptLineNumber + ': ' + $_.Exception.Message) }) -Compress -Depth 3)
  }
  exit 0
}
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  if ($Mode -eq 'providers') { Add-Type -AssemblyName UIAutomationClientsideProviders }
  $condition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $TargetPid)
  $tops = [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $condition)
  $items = New-Object 'System.Collections.Generic.List[string]'
  foreach ($top in $tops) {
    foreach ($element in $top.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) {
      if ($items.Count -ge 30) { break }
      $hasValue = $false
      $pattern = $null
      if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) { $hasValue = $true }
      $items.Add(('{0}|{1}|value={2}' -f ([string]$element.Current.ControlType.ProgrammaticName), [string]$element.Current.ClassName, $hasValue))
    }
  }
  Write-Output (ConvertTo-Json -InputObject ([ordered]@{ mode = $Mode; topLevel = [int]$tops.Count; items = $items.ToArray() }) -Compress -Depth 4)
} catch {
  Write-Output (ConvertTo-Json -InputObject ([ordered]@{ mode = $Mode; error = ($_.Exception.GetType().Name + ' line ' + $_.InvocationInfo.ScriptLineNumber + ': ' + $_.Exception.Message) }) -Compress -Depth 3)
}
