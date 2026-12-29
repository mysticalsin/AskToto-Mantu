
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { 'METIS_ACL_CONSTRAINED_LANGUAGE'; exit }
$ErrorActionPreference = 'Stop'
$path = $env:METIS_ACL_PATH
$sid = [Security.Principal.SecurityIdentifier]
$hash = ''
try {
  if ([IO.Directory]::Exists($path)) { $acl = [IO.Directory]::GetAccessControl($path, 'Access, Owner') }
  else {
    $file = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite, Delete')
    $acl = $file.GetAccessControl()
    if ($file.Length -le 1048576) {
      $hash = [BitConverter]::ToString([Security.Cryptography.SHA256CryptoServiceProvider]::new().ComputeHash($file))
    }
  }
  $aces = foreach ($ace in $acl.GetAccessRules($true, $true, $sid)) {
    '{"sid":"' + $ace.IdentityReference.Value + '","rights":' + [int]$ace.FileSystemRights + ',"type":"' + $ace.AccessControlType + '"}'
  }
  '{"owner":"' + $acl.GetOwner($sid).Value + '","aces":[' + ($aces -join ',') + '],"sha256":"' + $hash.Replace('-', '').ToLowerInvariant() + '"}'
} catch { '' }