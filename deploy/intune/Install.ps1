# Intune Win32 app, install behavior: USER. The NSIS installer is per-user and refuses Program Files.
# The Entra SSO config is compiled into the installer at build time, so nothing else needs deploying.
$setup = Get-ChildItem -Path $PSScriptRoot -Filter 'Metis-Setup-*.exe' | Select-Object -First 1
if (-not $setup) { Write-Error 'Metis-Setup-*.exe not found next to Install.ps1'; exit 1 }
$p = Start-Process -FilePath $setup.FullName -ArgumentList '/S' -Wait -PassThru
exit $p.ExitCode
