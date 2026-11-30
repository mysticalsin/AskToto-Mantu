# Read-only Windows UI Automation walk of the front meeting window.
# Launched with -File by the app. No invoke, no clicks, no value writes.
# One JSON object on stdout. Failures use a fixed reason and never quote UI text.

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8

function Write-Result([string]$json) {
  [Console]::Out.WriteLine($json)
}

function Esc([string]$value) {
  if ([string]::IsNullOrEmpty($value)) { return '' }
  $trimmed = $value
  if ($trimmed.Length -gt 200) { $trimmed = $trimmed.Substring(0, 200) }
  $sb = New-Object System.Text.StringBuilder ($trimmed.Length + 8)
  foreach ($c in $trimmed.ToCharArray()) {
    $code = [int]$c
    if ($code -eq 92) { [void]$sb.Append('\\') }
    elseif ($code -eq 34) { [void]$sb.Append('\"') }
    elseif ($code -lt 32 -or $code -eq 127 -or ($code -ge 128 -and $code -le 159)) {
      [void]$sb.Append(('\u{0:x4}' -f $code))
    } else {
      [void]$sb.Append($c)
    }
  }
  return $sb.ToString()
}

function Score-Node([string]$name, [string]$description) {
  $blob = $name + ' ' + $description
  if ($blob -match 'caption|subtitle|transcript|participant|attendee|\bpeople\b|speaking|talking') { return 2 }
  if (-not [string]::IsNullOrWhiteSpace($name)) { return 1 }
  return 0
}

function Test-BrowserMeeting([string]$title) {
  return $title -match '\bZoom\b' -or
    $title -match '\bMicrosoft Teams\b|\bTeams Meeting\b' -or
    $title -match '\bGoogle Meet\b|\bMeet\s[-–—]' -or
    $title -match 'meet\.google\.com'
}

function Get-CandidateScore([string]$title, [bool]$frontmost, [bool]$browser) {
  $text = ''
  if ($null -ne $title) { $text = $title.Trim() }
  if ($browser) {
    if (Test-BrowserMeeting $text) { if ($frontmost) { return 3 } else { return 2 } }
    return 0
  }
  $shell = $text -match '^(Zoom Workplace|Zoom\.us|Zoom|Microsoft Teams|Teams)$'
  if ($shell -or $text.Length -eq 0) { if ($frontmost) { return 1 } else { return 0 } }
  if ($frontmost) { return 3 }
  return 2
}

try {
  Add-Type -AssemblyName UIAutomationClient
  if (-not ('Metis.Foreground' -as [type])) {
    Add-Type -Namespace Metis -Name Foreground -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern System.IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, out uint processId);
'@
  }
  $specs = @(
    @{ Name = 'Zoom'; App = 'zoom'; Browser = $false },
    @{ Name = 'ms-teams'; App = 'teams'; Browser = $false },
    @{ Name = 'Teams'; App = 'teams'; Browser = $false },
    @{ Name = 'chrome'; App = 'meet'; Browser = $true },
    @{ Name = 'msedge'; App = 'meet'; Browser = $true },
    @{ Name = 'brave'; App = 'meet'; Browser = $true },
    @{ Name = 'Arc'; App = 'meet'; Browser = $true },
    @{ Name = 'Safari'; App = 'meet'; Browser = $true }
  )
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $fgPid = -1
  try {
    $hwnd = [Metis.Foreground]::GetForegroundWindow()
    $procId = [uint32]0
    [void][Metis.Foreground]::GetWindowThreadProcessId($hwnd, [ref]$procId)
    $fgPid = [int]$procId
  } catch {
    $fgPid = -1
  }
  $bestWin = $null
  $app = 'unknown'
  $title = ''
  $bestScore = 0
  foreach ($spec in $specs) {
    $procName = [string]$spec.Name
    $foundProcs = @()
    try {
      $foundProcs = @(Get-Process -Name $procName -ErrorAction SilentlyContinue)
    } catch {
      continue
    }
    foreach ($proc in $foundProcs) {
      if ($null -eq $proc) { continue }
      $cond = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ProcessIdProperty,
        [int]$proc.Id
      )
      $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)
      if ($wins.Count -lt 1) { continue }
      $win = $wins.Item(0)
      $winTitle = [string]$win.Current.Name
      $front = ([int]$proc.Id -eq $fgPid)
      $score = Get-CandidateScore $winTitle $front ([bool]$spec.Browser)
      if ($score -gt $bestScore) {
        $bestScore = $score
        $bestWin = $win
        $app = [string]$spec.App
        $title = $winTitle
      }
    }
  }
  if ($null -eq $bestWin) {
    Write-Result '{"ok":true,"found":false}'
    exit 0
  }
  $script:budget = 0
  $script:maxDepth = 6
  $script:maxNodes = 32
  $script:maxChildren = 12
  function Walk($el, [int]$depth) {
    if ($null -eq $el -or $depth -gt $script:maxDepth -or $script:budget -ge $script:maxNodes) { return '' }
    $script:budget++
    $name = ''
    $role = ''
    $description = ''
    try { $name = Esc ([string]$el.Current.Name) } catch { $name = '' }
    try { $role = Esc ([string]$el.Current.ControlType.ProgrammaticName) } catch { $role = '' }
    try { $description = Esc ([string]$el.Current.HelpText) } catch { $description = '' }
    $childJson = ''
    if ($depth -lt $script:maxDepth -and $script:budget -lt $script:maxNodes) {
      $ranked = New-Object System.Collections.Generic.List[object]
      $child = $walker.GetFirstChild($el)
      $index = 0
      while ($null -ne $child -and $index -lt 40) {
        $cn = ''
        $cd = ''
        try { $cn = [string]$child.Current.Name } catch { $cn = '' }
        try { $cd = [string]$child.Current.HelpText } catch { $cd = '' }
        $ranked.Add([pscustomobject]@{ El = $child; Score = (Score-Node $cn $cd); Index = $index })
        $child = $walker.GetNextSibling($child)
        $index++
      }
      $fanout = $script:maxChildren
      if ($depth -ge 2) { $fanout = 8 }
      $picked = @(
        $ranked |
          Sort-Object @{ Expression = 'Score'; Descending = $true }, @{ Expression = 'Index'; Ascending = $true } |
          Select-Object -First $fanout
      )
      foreach ($item in $picked) {
        if ($null -eq $item) { continue }
        if ($script:budget -ge $script:maxNodes) { break }
        $piece = Walk $item.El ($depth + 1)
        if ($piece) {
          if ($childJson) { $childJson += ',' }
          $childJson += $piece
        }
      }
    }
    $parts = @()
    if ($role) { $parts += '"role":"' + $role + '"' }
    if ($name) { $parts += '"name":"' + $name + '"' }
    if ($description) { $parts += '"description":"' + $description + '"' }
    if ($childJson) { $parts += '"children":[' + $childJson + ']' }
    if ($parts.Count -eq 0) { return '' }
    return '{' + ($parts -join ',') + '}'
  }
  $tree = Walk $bestWin 0
  if (-not $tree) { $tree = '{}' }
  Write-Result ('{"ok":true,"found":true,"app":"' + $app + '","title":"' + (Esc $title) + '","nodes":[' + $tree + ']}')
} catch {
  Write-Result '{"ok":false,"reason":"unavailable"}'
  exit 0
}
