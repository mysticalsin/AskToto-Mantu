# Métis: Intune package (Windows)

`pipelines/windows-installer.yml` builds the lean setup `.exe` on every merge into `main` and publishes two artifacts:
`windows` (installer + update metadata) and `intune` (this folder's output: `Install.intunewin`, `Detect.ps1`, this file).
Download `intune` from the run's Artifacts tab.

The Entra SSO values are compiled into the installer (`METIS_SSO_*`, see the pipeline header), so no config file or
platform script is needed. The build is unsigned: Intune-delivered installs are not checked by SmartScreen.

## Intune Win32 app

| Field | Value |
|---|---|
| App package file | `Install.intunewin` |
| Install command | `powershell.exe -ExecutionPolicy Bypass -File Install.ps1` |
| Uninstall command | `powershell.exe -ExecutionPolicy Bypass -File Uninstall.ps1` |
| Install behavior | **User** (the installer is per-user and refuses Program Files) |
| Restart behavior | No specific action |
| Requirements | 64-bit, Windows 10 1607 or later |
| Detection rule | Custom script `Detect.ps1`; 64-bit host; signature check off |
| Assignment | Required, pilot Entra group |

The app installs to `%LOCALAPPDATA%\Programs\Metis`. A newer version uploaded as a new `.intunewin` replaces the old one
on the same app (Intune → app → Properties → Edit the package file).

## Not covered

- Code signing: with no Mantu code-signing certificate, devices that enforce AppLocker, WDAC or Smart App Control
  can block the unsigned installer. Sign it once a certificate exists.
- The lean package carries no local model or speech model; the app offers them as optional components.
