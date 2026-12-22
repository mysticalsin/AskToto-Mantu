# Intune Win32 app, install behavior: USER. The NSIS installer is per-user and refuses Program Files.
# The Entra SSO config is compiled into the installer at build time, so nothing else needs deploying.
$setup = Get-ChildItem -Path $PSScriptRoot -Filter 'Metis-Setup-*.exe' | Select-Object -First 1
if (-not $setup) { Write-Error 'Metis-Setup-*.exe not found next to Install.ps1'; exit 1 }

# A silent install closes a running Metis, maybe in the middle of a meeting. While it runs for this user, answer
# 1618 (Intune: retry later) instead. Not for ever: after $waitDays days for this version the upgrade goes ahead.
$waitDays = 3
$marker = Join-Path $env:LOCALAPPDATA "$($setup.BaseName).waiting"
$session = (Get-Process -Id $PID).SessionId
$running = Get-Process -Name 'Metis' -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session }
if ($running) {
  if (-not (Test-Path -LiteralPath $marker)) { New-Item -ItemType File -Path $marker | Out-Null }
  if ((Get-Item -LiteralPath $marker).LastWriteTime -gt (Get-Date).AddDays(-$waitDays)) { exit 1618 }
}

$p = Start-Process -FilePath $setup.FullName -ArgumentList '/S' -Wait -PassThru
if ($p.ExitCode -eq 0) { Remove-Item -LiteralPath $marker -ErrorAction SilentlyContinue }
exit $p.ExitCode
