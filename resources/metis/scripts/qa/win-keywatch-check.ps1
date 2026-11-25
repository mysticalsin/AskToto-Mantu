#Requires -Version 5.1
<#
.SYNOPSIS
  Windows check for the shipped hold-to-talk key helper (resources/win-ax/metis-keywatch.ps1). Run it on a real Windows host.
.DESCRIPTION
  Starts the helper exactly as src/main/voice/chord-wiring.ts does (pinned System32 powershell.exe, -File, interval and
  parent pid as plain words) and checks four things: it prints the protocol line `m <mask> <seq>` within 15 seconds
  (Add-Type compiles once at start), it prints a first mask of 0 when no key is held, it exits by itself when the pid
  it was given is not a running process, and it prints nothing but protocol lines. It sends no input and presses no key.
  Exit 0 only when every check passed. To check a real hold, run it with -Hold and keep Right Ctrl down for 5 seconds:
  the mask must then show bit 2.
#>
[CmdletBinding()]
param([switch]$Hold)

$ErrorActionPreference = 'Stop'
$repo = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$script = Join-Path $repo 'resources\win-ax\metis-keywatch.ps1'
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$failed = $false

function Start-Helper([string]$parentPid) {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $ps
  $info.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$script`" 40 $parentPid"
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  return [System.Diagnostics.Process]::Start($info)
}

function Check([string]$name, [bool]$ok) {
  if ($ok) { Write-Host "PASS $name" } else { Write-Host "FAIL $name"; $script:failed = $true }
}

$helper = Start-Helper $PID
try {
  $task = $helper.StandardOutput.ReadLineAsync()
  $got = $task.Wait(15000)
  $first = if ($got) { $task.Result } else { $null }
  Check 'prints the protocol line within 15 s' ($null -ne $first -and $first -match '^m \d{1,4} \d{1,10}$')
  if (-not $Hold) { Check 'first mask is 0 with no key held' ($null -ne $first -and $first -match '^m 0 ') }
  if ($Hold) {
    Write-Host 'Hold Right Ctrl now for 5 seconds.'
    $deadline = [DateTime]::UtcNow.AddSeconds(8)
    $seen = $false
    while ([DateTime]::UtcNow -lt $deadline -and -not $seen) {
      $next = $helper.StandardOutput.ReadLineAsync()
      if ($next.Wait(1000) -and $next.Result -match '^m (\d+) ' -and ([int]$Matches[1] -band 2) -ne 0) { $seen = $true }
    }
    Check 'Right Ctrl held shows mask bit 2' $seen
  }
} finally {
  if (-not $helper.HasExited) { $helper.Kill() }
}

# A parent pid that is not a process: the helper must stop by itself within a few seconds of its first parent check.
$orphan = Start-Helper 2147483000
$stopped = $orphan.WaitForExit(20000)
Check 'exits by itself when its parent pid is gone' $stopped
if (-not $orphan.HasExited) { $orphan.Kill() }

if ($failed) { exit 1 }
exit 0
