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

A silent install closes a running Métis, and it may be in a meeting. While Métis runs for the signed-in user,
`Install.ps1` therefore changes nothing and returns `1618`, which must stay mapped to **Retry** on the app's Program tab
(the default).

**After three days of this for one version, the next attempt installs anyway. It closes Métis, also during a meeting, and
does not start it again**: the user has to open it. That is how a laptop where Métis is always open still gets upgraded.
The start of the wait is remembered in `%LOCALAPPDATA%\Metis-Setup-<version>.waiting`; an install attempt or an uninstall
removes it, so a failed install waits three days again.

## Rolling back

Neither Intune detection nor the app goes down a version: `Detect.ps1` counts a newer copy as installed, and the updater
refuses downgrades. To roll a fleet back, **ship a higher version** that contains the previous good code, through the
same two files as any upgrade.

- **PCs under the policy below** never update themselves: they get the higher version from Intune only.
- **Per-machine (MSI) PCs** never update themselves either: deploy the higher `Metis-<version>.msi` the way the first
  one was deployed. This Intune package does not replace an MSI install, it adds a per-user copy beside an older one.
- **PCs with neither** also pick up the higher version from the public feed, if it is published there.

A PC on which the helper check failed after an update does not take that version again. An unmanaged PC offers a
reinstall link to the previous version in Settings → About. A PC under the policy or with the MSI says "Ask your IT team
for the previous version." instead, because the next deployment would undo a manual reinstall: deploy a higher version.
A release older than this behaviour does not remember the failed version: a PC rolled back to one takes it again.

## Turning self-update off (managed fleets)

Without a policy the per-user app updates itself from the public release feed. To leave versions to Intune, save the
script below as `Set-MetisPolicy.ps1` and add it as a platform script (Devices → Scripts and remediations → Platform
scripts) with **Run this script using the logged on credentials: No** and **64-bit PowerShell: Yes**, assigned to the
same devices. It writes `%ProgramData%\Métis\managed-config.json`, the only machine-wide file the app reads, and makes it
writable by administrators only (the app ignores it otherwise). The app then shows "Updates are managed by your
organisation." A per-machine MSI install never self-updates, with or without this file.

The script fails without writing anything when the folder or the file is a link, or is not owned by SYSTEM or
Administrators (a user can create `%ProgramData%\Métis` first): look at it, remove it, run again. It also fails when a
policy file with other content is already there: add `"disableAutoUpdate": true` to that file instead. It replaces the
permissions on the folder and the file, so entries added by hand are removed.

```powershell
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:ProgramData "M$([char]0x00E9)tis"
$file = Join-Path $dir 'managed-config.json'
$policy = '{"disableAutoUpdate": true}'
$trusted = 'S-1-5-18', 'S-1-5-32-544'

function Stop-Policy([string]$why) { Write-Error $why -ErrorAction Continue; exit 1 }

# A link, or a folder or file made by someone else, is never taken over.
function Assert-Ours([string]$path) {
  if ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    Stop-Policy "$path is a link. Remove it, then run again."
  }
  $owner = (Get-Acl -LiteralPath $path).GetOwner([System.Security.Principal.SecurityIdentifier]).Value
  if ($trusted -notcontains $owner) { Stop-Policy "$path is not owned by SYSTEM or Administrators." }
}

# /reset first: it drops entries someone added by name, which /inheritance:r alone would keep.
function Protect-Path([string]$path, [string[]]$grants) {
  icacls.exe $path /reset | Out-Null
  if ($LASTEXITCODE -ne 0) { Stop-Policy "icacls /reset failed on $path" }
  icacls.exe $path /inheritance:r /grant:r $grants | Out-Null
  if ($LASTEXITCODE -ne 0) { Stop-Policy "icacls /grant failed on $path" }
}

function Assert-NoOtherPolicy {
  if (-not (Test-Path -LiteralPath $file)) { return }
  Assert-Ours $file
  if ("$(Get-Content -LiteralPath $file -Raw)".Trim() -ne $policy) {
    Stop-Policy "$file already holds another policy. Add disableAutoUpdate to it by hand."
  }
}

if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
Assert-Ours $dir
# Read only: with another policy there, the permissions are left as IT set them.
Assert-NoOtherPolicy
# Then the folder is locked, and the file looked at again, so nobody can swap it before it is written.
Protect-Path $dir @('*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-32-545:(OI)(CI)RX')
Assert-NoOtherPolicy
Set-Content -LiteralPath $file -Value $policy -Encoding ASCII
Protect-Path $file @('*S-1-5-18:F', '*S-1-5-32-544:F', '*S-1-5-32-545:R')

# Check the result the way the app does: our content, a trusted owner, nobody else able to write.
Assert-Ours $file
$writers = (Get-Acl -LiteralPath $file).GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) |
  Where-Object { $_.AccessControlType -eq 'Allow' -and ([int]$_.FileSystemRights -band 0x500D0116) -and
    $trusted -notcontains $_.IdentityReference.Value }
if ($writers) { Stop-Policy "$file is still writable by others." }
if ("$(Get-Content -LiteralPath $file -Raw)".Trim() -ne $policy) { Stop-Policy "$file does not hold the policy." }
exit 0
```

## Not covered

- Code signing outside SG_AZ_Mantu_Metis: a device without APP-MANTU-ROOT-CA does not trust the signature, so
  SmartScreen, AppLocker, WDAC or Smart App Control may still block it.
- The lean package carries no local model or speech model; the app offers them as optional components.
