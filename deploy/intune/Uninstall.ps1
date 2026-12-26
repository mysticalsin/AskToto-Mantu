# Intune uninstall command, user context. Finds the per-user NSIS uninstaller next to Metis.exe.
Remove-Item "$env:LOCALAPPDATA\Metis-Setup-*.waiting" -ErrorAction SilentlyContinue
$u = Get-ChildItem "$env:LOCALAPPDATA\Programs" -Filter 'Uninstall*.exe' -Recurse -Depth 2 -ErrorAction SilentlyContinue |
  Where-Object { Test-Path (Join-Path $_.DirectoryName 'Metis.exe') } | Select-Object -First 1
if (-not $u) { exit 0 }
Get-Process Metis -ErrorAction SilentlyContinue | Stop-Process -Force
$p = Start-Process -FilePath $u.FullName -ArgumentList '/S' -Wait -PassThru
exit $p.ExitCode
