<#
.SYNOPSIS
  Start one process as a local Windows user (CreateProcessWithLogonW through System.Diagnostics.ProcessStartInfo).

.DESCRIPTION
  The password comes from $env:ACC_PW and is never printed. The child's environment is the JSON object in EnvFile
  only (plus nothing from this process), so the in-run password cannot leak into the app. Prints ONE JSON line:
    {"ok":true,"pid":123}                                  the process started (not waited for), or
    {"ok":true,"pid":123,"exitCode":0,"timedOut":false}    with -Wait
    {"ok":false,"stage":"start","type":"Win32Exception","code":1326}   it could not be started
  Only exception class names and Win32 codes are printed: messages can carry user names or paths.
#>
param(
  [Parameter(Mandatory = $true)][string]$FilePath,
  [string]$Arguments = '',
  [Parameter(Mandatory = $true)][string]$UserName,
  [Parameter(Mandatory = $true)][string]$EnvFile,
  [string]$WorkingDirectory = '',
  [switch]$Wait,
  [int]$TimeoutSeconds = 120
)

$ErrorActionPreference = 'Stop'
try {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $FilePath
  $psi.Arguments = $Arguments
  $psi.UseShellExecute = $false
  $psi.UserName = $UserName
  $psi.Domain = '.'
  # Built by hand: ConvertTo-SecureString needs the Microsoft.PowerShell.Security module, which fails to load when the
  # parent (a pwsh 7 runner step) leaked its PSModulePath into this Windows PowerShell 5.1 process.
  $secure = New-Object System.Security.SecureString
  foreach ($ch in $env:ACC_PW.ToCharArray()) { $secure.AppendChar($ch) }
  $secure.MakeReadOnly()
  $psi.Password = $secure
  $psi.LoadUserProfile = $true
  if ($WorkingDirectory -ne '') { $psi.WorkingDirectory = $WorkingDirectory }
  $psi.EnvironmentVariables.Clear()
  $map = Get-Content -Raw -Encoding UTF8 -Path $EnvFile | ConvertFrom-Json
  foreach ($prop in $map.PSObject.Properties) { $psi.EnvironmentVariables[$prop.Name] = [string]$prop.Value }
  $proc = [System.Diagnostics.Process]::Start($psi)
  if ($Wait) {
    $done = $proc.WaitForExit($TimeoutSeconds * 1000)
    if (-not $done) { try { $proc.Kill() } catch { } }
    $exitCode = if ($done) { $proc.ExitCode } else { -1 }
    [ordered]@{ ok = $true; pid = $proc.Id; exitCode = $exitCode; timedOut = (-not $done) } | ConvertTo-Json -Compress
  } else {
    [ordered]@{ ok = $true; pid = $proc.Id } | ConvertTo-Json -Compress
  }
} catch {
  $inner = $_.Exception
  while ($inner.InnerException) { $inner = $inner.InnerException }
  $code = 0
  if ($inner -is [System.ComponentModel.Win32Exception]) { $code = $inner.NativeErrorCode }
  # The step log (never the report) gets the line and the message with the user name and password scrubbed.
  $msg = [string]$_.Exception.Message
  foreach ($secret in @($env:ACC_PW, $UserName)) { if ($secret) { $msg = $msg.Replace($secret, '<scrubbed>') } }
  [Console]::Error.WriteLine("launch-as-user failed at line $($_.InvocationInfo.ScriptLineNumber): $($inner.GetType().FullName): $msg")
  [ordered]@{ ok = $false; stage = 'start'; type = $inner.GetType().Name; code = $code } | ConvertTo-Json -Compress
}
