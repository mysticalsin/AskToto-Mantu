# Métis: Intune package (Windows)

`pipelines/windows-installer.yml` builds the lean setup `.exe` on every merge into `main` and publishes two artifacts:
`windows` (installer + update metadata) and `intune` (this folder's output: `Install.intunewin`, `Detect.ps1`, this file).
Download `intune` from the run's Artifacts tab.

The Entra SSO values are compiled into the installer (`METIS_SSO_*`, see the pipeline header), so sign-in needs no config
file or platform script. The installer is signed with Mantu's internal code-signing certificate; devices trust it
through APP-MANTU-ROOT-CA, pushed to SG_AZ_Mantu_Metis.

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

The app installs to `%LOCALAPPDATA%\Programs\Metis`.

## Upgrading

Change **both** on the same app (Intune → app → Properties): the package file (the new `Install.intunewin`) and the
detection script (the new `Detect.ps1` from the same run). `Detect.ps1` carries the version it was built with: an older
copy is reported as not installed, so Intune installs over it; the same or a newer copy counts as installed.

`Detect.ps1` also accepts a current per-machine MSI copy under Program Files, so no second per-user copy is added.
`Uninstall.ps1` removes only the per-user copy; remove an MSI install with `msiexec /x`.

## Turning self-update off (managed fleets)

Without a policy the per-user app updates itself from the public release feed. To leave versions to Intune, save the
script below as `Set-MetisPolicy.ps1` and add it as a platform script (Devices → Scripts and remediations → Platform
scripts) with **Run this script using the logged on credentials: No** and **64-bit PowerShell: Yes**, assigned to the
same devices. It writes `%ProgramData%\Métis\managed-config.json`, the only machine-wide file the app reads, and makes it
writable by administrators only (the app ignores it otherwise). The app then shows "Updates are managed by your
organisation." A per-machine MSI install never self-updates, with or without this file.

If a policy file with other content is already there, the script changes nothing and fails: add
`"disableAutoUpdate": true` to that file instead.

```powershell
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:ProgramData "M$([char]0x00E9)tis"
$file = Join-Path $dir 'managed-config.json'
$policy = '{"disableAutoUpdate": true}'
if ((Test-Path -LiteralPath $file) -and ("$(Get-Content -LiteralPath $file -Raw)".Trim() -ne $policy)) {
  Write-Error "$file already holds another policy. Add disableAutoUpdate to it by hand." -ErrorAction Continue
  exit 1
}
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Set-Content -LiteralPath $file -Value $policy -Encoding ASCII
# SYSTEM and Administrators own and write; Users read only.
foreach ($path in $dir, $file) {
  icacls.exe $path /setowner '*S-1-5-32-544' | Out-Null
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
icacls.exe $dir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
icacls.exe $file /inheritance:r /grant:r '*S-1-5-18:F' '*S-1-5-32-544:F' '*S-1-5-32-545:R' | Out-Null
exit $LASTEXITCODE
```

## Not covered

- Code signing outside SG_AZ_Mantu_Metis: a device without APP-MANTU-ROOT-CA does not trust the signature, so
  SmartScreen, AppLocker, WDAC or Smart App Control may still block it.
- The lean package carries no local model or speech model; the app offers them as optional components.
