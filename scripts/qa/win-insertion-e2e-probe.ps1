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
  [Parameter(Mandatory = $true)][int]$TargetPid,
  [ValidateSet('plain', 'providers')][string]$Mode = 'plain'
)
$ErrorActionPreference = 'Stop'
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
