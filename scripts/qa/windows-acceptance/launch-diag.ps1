# TEMPORARY diagnostic (WIN-UNBLOCK): why can the runner not start a process as a synthetic user?
$ErrorActionPreference = 'Continue'
$pw = 'Aa1!' + ([guid]::NewGuid().ToString('N')) + ([guid]::NewGuid().ToString('N')).Substring(0,8)
Write-Host "::add-mask::$pw"
$env:ACC_PW = $pw
$user = 'Metis Q&A User'
function Say($m) { Write-Host "DIAG: $m" }
Say ("whoami=" + (whoami) + " ps=" + $PSVersionTable.PSVersion)
Say ("seclogon=" + ((Get-Service seclogon | ForEach-Object { "$($_.Status)/$($_.StartType)" })))
net user $user $pw /add /y /expires:never | Out-Null
Say "net user add exit=$LASTEXITCODE"
$ps51 = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$tmp = Join-Path $env:RUNNER_TEMP 'diag'
New-Item -ItemType Directory -Force $tmp | Out-Null
icacls $tmp /grant "Users:(OI)(CI)RX" | Out-Null

# 1. exact production-style launcher, with full error detail
$one = @'
$ErrorActionPreference = 'Stop'
try {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = "$env:SystemRoot\System32\cmd.exe"
  $psi.Arguments = '/c exit 0'
  $psi.UseShellExecute = $false
  $psi.UserName = 'Metis Q&A User'
  $psi.Domain = '.'
  $psi.Password = ConvertTo-SecureString $env:ACC_PW -AsPlainText -Force
  $psi.LoadUserProfile = $true
  $p = [System.Diagnostics.Process]::Start($psi)
  $p.WaitForExit(30000) | Out-Null
  Write-Host "DIAG: V1 started pid=$($p.Id) exit=$($p.ExitCode)"
} catch {
  $e = $_.Exception
  while ($e) { Write-Host ("DIAG: V1 EXC " + $e.GetType().FullName + " :: " + $e.Message); $e = $e.InnerException }
  Write-Host ("DIAG: V1 pos " + $_.InvocationInfo.PositionMessage)
}
'@
Set-Content -Path "$tmp\v1.ps1" -Value $one
& $ps51 -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$tmp\v1.ps1"

# 2. Start-Process -Credential
$two = @'
try {
  $sec = ConvertTo-SecureString $env:ACC_PW -AsPlainText -Force
  $cred = New-Object System.Management.Automation.PSCredential('.\Metis Q&A User', $sec)
  $p = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/c','exit 0' -Credential $cred -LoadUserProfile -WorkingDirectory "$env:SystemRoot\System32" -Wait -PassThru -WindowStyle Hidden
  Write-Host "DIAG: V2 exit=$($p.ExitCode)"
} catch {
  $e = $_.Exception
  while ($e) { Write-Host ("DIAG: V2 EXC " + $e.GetType().FullName + " :: " + $e.Message); $e = $e.InnerException }
}
'@
Set-Content -Path "$tmp\v2.ps1" -Value $two
& $ps51 -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$tmp\v2.ps1"

# 3. scheduled task
$out = "$tmp\task-out.txt"
icacls $tmp /grant "Users:(OI)(CI)M" | Out-Null
$cmdline = "cmd.exe /c whoami > `"$out`""
schtasks /Create /TN accdiag /TR $cmdline /SC ONCE /ST 00:00 /RU $user /RP $pw /RL LIMITED /F
Say "schtasks create exit=$LASTEXITCODE"
schtasks /Run /TN accdiag
Say "schtasks run exit=$LASTEXITCODE"
Start-Sleep -Seconds 8
Say ("task out exists=" + (Test-Path $out))
if (Test-Path $out) { Say ("task whoami=" + (Get-Content $out)) }
schtasks /Query /TN accdiag /V /FO LIST | Select-String 'Last Result|Status|Run As'
net user $user /delete | Out-Null
exit 0
