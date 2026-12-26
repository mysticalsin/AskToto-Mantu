# Intune custom detection script (run as the signed-in user, 64-bit).
# Intune reads "installed" only from exit code 0 AND text on STDOUT, and reads anything on STDERR as not installed:
# https://learn.microsoft.com/en-us/intune/intune-service/apps/apps-win32-add (detection rules).
# $required is the version this package deploys (package.json; a repository test keeps the two equal). An older copy
# is reported as not installed, so Intune runs Install.ps1; a newer copy counts as installed, so it is never downgraded.
$required = '2.21.3'

function Test-MetisVersion([string]$installed, [string]$required) {
  # FileVersion is x.y.z, sometimes followed by a build number, or x.y.z-pre. Anything else is not trusted.
  if ($installed -notmatch '^\s*(\d{1,9}\.\d{1,9}\.\d{1,9})(\.\d+)*(-[0-9A-Za-z.-]+)?\s*$') { return $false }
  $core = [version]$Matches[1]
  # A pre-release comes before the release with the same number.
  if ($Matches[3]) { return $core -gt [version]$required }
  return $core -ge [version]$required
}

# Per-user (this package) and per-machine (the MSI, under Program Files).
$exes = @(Get-ChildItem "$env:LOCALAPPDATA\Programs" -Filter 'Metis.exe' -Recurse -Depth 2 -ErrorAction SilentlyContinue)
$exes += @(Get-Item "$env:ProgramFiles\*\Metis.exe" -ErrorAction SilentlyContinue)
foreach ($exe in $exes) {
  $found = $exe.VersionInfo.FileVersion
  if (Test-MetisVersion $found $required) { Write-Output "Metis $found installed: $($exe.FullName)"; exit 0 }
}
exit 1
