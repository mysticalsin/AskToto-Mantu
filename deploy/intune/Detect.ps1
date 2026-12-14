# Intune custom detection script (run as the signed-in user, 64-bit). Stdout + exit 0 = installed.
$f = Get-ChildItem "$env:LOCALAPPDATA\Programs" -Filter 'Metis.exe' -Recurse -Depth 2 -ErrorAction SilentlyContinue | Select-Object -First 1
if ($f) { Write-Output "Metis installed: $($f.FullName)"; exit 0 } else { exit 1 }
