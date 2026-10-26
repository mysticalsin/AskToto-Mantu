#Requires -Version 5.1
<#
.SYNOPSIS
  Real-desktop Windows E2E for the shipped UI Automation / SendInput insertion helper.
.DESCRIPTION
  Opens real Windows applications, focuses their real controls, invokes the shipped PowerShell helper with the same
  executable and arguments as win-ax-helper.ts, then independently reads the target. Receipts contain only case
  metadata and booleans; synthetic field content stays in memory or in the temporary WinForms host channel.
.PARAMETER OutDir
  Directory for content-free JSONL receipts and the summary JSON.
.PARAMETER DryRun
  Print the planned case IDs without opening windows or starting any application; exits 2 because no test ran.
.EXAMPLE
  .\scripts\qa\win-insertion-e2e.ps1 -OutDir "$env:RUNNER_TEMP\win-insertion-e2e"
#>
[CmdletBinding()]
param(
  [string]$OutDir = (Join-Path ([System.IO.Path]::GetTempPath()) 'metis-win-insertion-e2e'),
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
# Version 1: the helper's JSON omits null members, so reading an absent property must yield $null, not throw.
Set-StrictMode -Version 1.0

$script:RepoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$script:PowerShellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$script:HostBinDir = Join-Path ([System.IO.Path]::GetTempPath()) ('metis-g24-hostbin-' + [Guid]::NewGuid().ToString('N'))
$script:HostPath = Join-Path $script:RepoRoot 'scripts\qa\win-insertion-e2e-host.ps1'
$script:HelperPath = Join-Path $script:RepoRoot 'resources\win-ax\metis-win-ax.ps1'
$script:Utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$script:OutputDirectory = [System.IO.Path]::GetFullPath($OutDir)
$script:ReceiptPath = Join-Path $script:OutputDirectory 'receipts.jsonl'
$script:SummaryPath = Join-Path $script:OutputDirectory 'summary.json'
$script:StdinProbed = $false
$script:RequiredFailures = 0
$script:OptionalFailures = 0
$script:CaseCount = 0
$script:Receipts = New-Object 'System.Collections.Generic.List[string]'
$script:HostProcesses = New-Object 'System.Collections.Generic.List[object]'
$script:ExternalProcessIds = New-Object 'System.Collections.Generic.HashSet[int]'

if ($DryRun) {
  $dryRun = [ordered]@{
    suite = 'G24-E2E'
    dryRun = $true
    executed = $false
    plannedCaseIds = @('C1', 'C1b', 'C1c', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9')
    pass = $false
  }
  Write-Output (ConvertTo-Json -InputObject $dryRun -Compress -Depth 4)
  exit 2
}

[void][System.IO.Directory]::CreateDirectory($script:OutputDirectory)
if ([System.IO.File]::Exists($script:ReceiptPath) -or [System.IO.File]::Exists($script:SummaryPath)) {
  throw 'output_receipts_already_exist_choose_a_fresh_outdir'
}
[System.IO.File]::WriteAllText($script:ReceiptPath, '', $script:Utf8NoBom)

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class WinInsertionE2ENative {
  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Explicit)]
  public struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT { public uint type; public INPUTUNION U; }

  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int command);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int maxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int maxCount);
  delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

  public static int WindowProcessId(IntPtr hwnd) {
    uint pid;
    GetWindowThreadProcessId(hwnd, out pid);
    return (int)pid;
  }

  public static IntPtr FindTopLevelWindow(int pid, string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindowsProc callback = delegate(IntPtr hwnd, IntPtr lParam) {
      uint owner;
      GetWindowThreadProcessId(hwnd, out owner);
      if ((int)owner != pid || !IsWindowVisible(hwnd)) return true;
      StringBuilder text = new StringBuilder(512);
      GetWindowText(hwnd, text, text.Capacity);
      if (String.Equals(text.ToString(), title, StringComparison.Ordinal)) { found = hwnd; return false; }
      return true;
    };
    EnumWindows(callback, IntPtr.Zero);
    GC.KeepAlive(callback);
    return found;
  }

  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr hwnd, uint msg, IntPtr wParam, StringBuilder lParam);
  [DllImport("user32.dll")] static extern IntPtr SendMessageW(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);

  // Win32 WM_GETTEXT readback of a classic EDIT/RichEdit control (independent of UI Automation patterns).
  public static string GetControlText(IntPtr hwnd) {
    IntPtr length = SendMessageW(hwnd, 0x000E, IntPtr.Zero, IntPtr.Zero);
    int n = (int)length;
    if (n < 0) n = 0;
    StringBuilder text = new StringBuilder(n + 2);
    SendMessageW(hwnd, 0x000D, new IntPtr(n + 1), text);
    return text.ToString();
  }

  public static string DescribeWindow(IntPtr hwnd) {
    if (hwnd == IntPtr.Zero) return "none";
    uint pid;
    GetWindowThreadProcessId(hwnd, out pid);
    StringBuilder text = new StringBuilder(256);
    GetWindowText(hwnd, text, text.Capacity);
    StringBuilder cls = new StringBuilder(256);
    GetClassName(hwnd, cls, cls.Capacity);
    return cls.ToString() + "|pid=" + pid + "|title=" + text.ToString();
  }

  public static IntPtr[] FindWindowsByClass(string className) {
    System.Collections.Generic.List<IntPtr> list = new System.Collections.Generic.List<IntPtr>();
    EnumWindowsProc callback = delegate(IntPtr hwnd, IntPtr lParam) {
      StringBuilder cls = new StringBuilder(256);
      GetClassName(hwnd, cls, cls.Capacity);
      if (String.Equals(cls.ToString(), className, StringComparison.Ordinal) && IsWindowVisible(hwnd)) list.Add(hwnd);
      return true;
    };
    EnumWindows(callback, IntPtr.Zero);
    GC.KeepAlive(callback);
    return list.ToArray();
  }

  public static bool ForceForeground(IntPtr hwnd) {
    IntPtr fg = GetForegroundWindow();
    uint ignored;
    uint fgThread = fg == IntPtr.Zero ? 0u : GetWindowThreadProcessId(fg, out ignored);
    uint targetThread = GetWindowThreadProcessId(hwnd, out ignored);
    uint me = GetCurrentThreadId();
    // An unassigned key (F24) tap makes this process the last-input owner so SetForegroundWindow is permitted.
    SendKey(0x87, false);
    SendKey(0x87, true);
    bool a1 = false, a2 = false;
    if (fgThread != 0 && fgThread != me) a1 = AttachThreadInput(me, fgThread, true);
    if (targetThread != 0 && targetThread != me) a2 = AttachThreadInput(me, targetThread, true);
    BringWindowToTop(hwnd);
    ShowWindow(hwnd, 5);
    bool result = SetForegroundWindow(hwnd);
    if (a1) AttachThreadInput(me, fgThread, false);
    if (a2) AttachThreadInput(me, targetThread, false);
    return result;
  }

  public static string[] ListWindows(int pid) {
    System.Collections.Generic.List<string> list = new System.Collections.Generic.List<string>();
    EnumWindowsProc callback = delegate(IntPtr hwnd, IntPtr lParam) {
      uint owner;
      GetWindowThreadProcessId(hwnd, out owner);
      if ((int)owner != pid) return true;
      StringBuilder text = new StringBuilder(256);
      GetWindowText(hwnd, text, text.Capacity);
      StringBuilder cls = new StringBuilder(256);
      GetClassName(hwnd, cls, cls.Capacity);
      list.Add(cls.ToString() + "|visible=" + IsWindowVisible(hwnd) + "|title=" + text.ToString());
      return true;
    };
    EnumWindows(callback, IntPtr.Zero);
    GC.KeepAlive(callback);
    return list.ToArray();
  }

  public static uint SendKey(ushort vk, bool keyUp) {
    INPUT input = new INPUT();
    input.type = 1;
    input.U.ki.wVk = vk;
    input.U.ki.wScan = 0;
    input.U.ki.dwFlags = keyUp ? 0x0002u : 0u;
    input.U.ki.time = 0;
    input.U.ki.dwExtraInfo = IntPtr.Zero;
    return SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT)));
  }
}
'@

function Get-ErrorCode {
  param([System.Exception]$Exception)
  if ($null -eq $Exception) { return 'unknown_error' }
  $message = [string]$Exception.Message
  if ($message -match '^[A-Za-z0-9_-]{1,100}$') { return $message }
  return 'exception_' + $Exception.GetType().Name
}

function Get-ErrorDetail {
  # Content-free: exception type, script line and message (messages here are harness/OS text, never field content).
  param([object]$ErrorRecord)
  if ($null -eq $ErrorRecord) { return 'no_error_record' }
  $line = 0
  try { $line = [int]$ErrorRecord.InvocationInfo.ScriptLineNumber } catch { }
  $type = 'unknown'
  $message = ''
  try { $type = $ErrorRecord.Exception.GetType().Name; $message = [string]$ErrorRecord.Exception.Message } catch { }
  if ($message.Length -gt 200) { $message = $message.Substring(0, 200) }
  return ('{0} line {1}: {2}' -f $type, $line, ($message -replace '[\r\n]+', ' '))
}

function Write-Diag {
  param([string]$Tag, [object]$Data)
  try { Write-Host ('DIAG ' + $Tag + ' ' + (ConvertTo-Json -InputObject $Data -Compress -Depth 4)) } catch { Write-Host ('DIAG ' + $Tag + ' unserializable') }
}

function Get-VisibleWindowsForProcess {
  param([int[]]$ProcessIds)
  $items = @()
  foreach ($id in $ProcessIds) {
    foreach ($entry in @([WinInsertionE2ENative]::ListWindows($id))) { $items += $entry }
  }
  return $items
}

function Add-CaseReceipt {
  param(
    [Parameter(Mandatory = $true)][string]$CaseId,
    [Parameter(Mandatory = $true)][bool]$Required,
    [Parameter(Mandatory = $true)][object]$Expected,
    [Parameter(Mandatory = $true)][object]$Observed,
    [Parameter(Mandatory = $true)][bool]$Pass
  )

  $receipt = [ordered]@{
    caseId = $CaseId
    required = $Required
    expected = $Expected
    observed = $Observed
    pass = [bool]$Pass
  }
  $line = ConvertTo-Json -InputObject $receipt -Compress -Depth 10
  [System.IO.File]::AppendAllText($script:ReceiptPath, $line + "`n", $script:Utf8NoBom)
  $script:Receipts.Add($line)
  $script:CaseCount++
  if (-not $Pass) {
    if ($Required) { $script:RequiredFailures++ } else { $script:OptionalFailures++ }
  }
  Write-Output $line
}

function New-NotRunObservation {
  param([Parameter(Mandatory = $true)][string]$Reason)
  return [ordered]@{
    outcome = 'not_run'
    reason = $Reason
    method = 'none'
    terminal = $false
    attempted = $false
    landing = 'not_checked'
    readback = 'none'
  }
}

function New-Observation {
  param(
    [object]$HelperCall,
    [string]$Landing = 'unknown',
    [string]$Readback = 'none',
    [string]$FallbackReason = 'helper_not_run'
  )

  if ($null -eq $HelperCall -or -not $HelperCall.ok -or $null -eq $HelperCall.result) {
    $reason = $FallbackReason
    if ($null -ne $HelperCall -and -not [string]::IsNullOrWhiteSpace([string]$HelperCall.reason)) { $reason = [string]$HelperCall.reason }
    return [ordered]@{
      outcome = 'not_run'
      reason = $reason
      method = 'none'
      terminal = $false
      attempted = $false
      landing = $Landing
      readback = $Readback
    }
  }

  $result = $HelperCall.result
  return [ordered]@{
    outcome = [string]$result.outcome
    reason = $result.reason
    method = [string]$result.method
    terminal = [bool]$result.terminal
    attempted = [bool]$result.attempted
    landing = $Landing
    readback = $Readback
  }
}

function New-CombinedObservation {
  param(
    [Parameter(Mandatory = $true)][object[]]$Observations,
    [string]$Landing = 'unknown',
    [string]$Readback = 'multiple'
  )

  $outcomes = @($Observations | ForEach-Object { [string]$_.outcome } | Select-Object -Unique)
  $methods = @($Observations | ForEach-Object { [string]$_.method } | Select-Object -Unique)
  $reasons = @($Observations | ForEach-Object { $_.reason } | Where-Object { $null -ne $_ } | Select-Object -Unique)
  $outcome = if ($outcomes.Count -eq 1) { $outcomes[0] } else { 'mixed' }
  $method = if ($methods.Count -eq 1) { $methods[0] } else { 'mixed' }
  $reason = if ($reasons.Count -eq 1) { $reasons[0] } elseif ($reasons.Count -gt 1) { 'mixed' } else { $null }
  return [ordered]@{
    outcome = $outcome
    reason = $reason
    method = $method
    terminal = [bool](@($Observations | Where-Object { $_.terminal }).Count -gt 0)
    attempted = [bool](@($Observations | Where-Object { $_.attempted }).Count -gt 0)
    landing = $Landing
    readback = $Readback
    subcases = @($Observations)
  }
}

function Invoke-WinAx {
  param(
    [Parameter(Mandatory = $true)][ValidateSet('ax-focus-snapshot', 'ax-insert')][string]$Command,
    [string]$RequestJson
  )

  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $script:PowerShellExe
  # Keep this argv contract aligned with winAxHelperClient's Windows spawn spec.
  $info.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File resources\win-ax\metis-win-ax.ps1 ' + $Command
  $info.WorkingDirectory = $script:RepoRoot
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardInput = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $info.StandardOutputEncoding = $script:Utf8NoBom
  $info.StandardErrorEncoding = $script:Utf8NoBom

  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $info
  try {
    if (-not $process.Start()) { return [pscustomobject]@{ ok = $false; reason = 'helper_start_failed'; result = $null } }
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    if ($null -ne $RequestJson) {
      # .NET Framework has no StandardInputEncoding: write UTF-8 (no BOM) bytes straight to the pipe, as node does.
      $requestBytes = $script:Utf8NoBom.GetBytes($RequestJson)
      $process.StandardInput.BaseStream.Write($requestBytes, 0, $requestBytes.Length)
      $process.StandardInput.BaseStream.Flush()
    }
    # Close the raw pipe, not the StreamWriter: closing the writer flushes its encoding preamble (a UTF-8 BOM) into stdin.
    $process.StandardInput.BaseStream.Close()
    if (-not $process.WaitForExit(30000)) {
      try { $process.Kill() } catch { }
      return [pscustomobject]@{ ok = $false; reason = 'helper_timeout'; result = $null }
    }
    $process.WaitForExit()
    $stdout = $stdoutTask.Result.Trim()
    $null = $stderrTask.Result
    if ([string]::IsNullOrWhiteSpace($stdout)) { return [pscustomobject]@{ ok = $false; reason = 'helper_empty_output'; result = $null } }
    try {
      $parsed = $stdout | ConvertFrom-Json
      if ($Command -eq 'ax-insert' -and [string]$parsed.reason -eq 'invalid_request' -and -not $script:StdinProbed) {
        $script:StdinProbed = $true
        $probe = New-Object System.Diagnostics.ProcessStartInfo
        $probe.FileName = $script:PowerShellExe
        $probe.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + (Join-Path $script:RepoRoot 'scripts\qa\win-insertion-e2e-probe.ps1') + '" -Mode stdin'
        $probe.UseShellExecute = $false; $probe.CreateNoWindow = $true
        $probe.RedirectStandardInput = $true; $probe.RedirectStandardOutput = $true
        $probeProcess = [System.Diagnostics.Process]::Start($probe)
        $probeBytes = $script:Utf8NoBom.GetBytes($RequestJson)
        Write-Host ('DIAG driver_request_bytes ' + (($probeBytes | Select-Object -First 4) -join ',') + ' len=' + $probeBytes.Length + ' firstChar=' + [int]$RequestJson[0])
        $probeProcess.StandardInput.BaseStream.Write($probeBytes, 0, $probeBytes.Length)
        $probeProcess.StandardInput.BaseStream.Close()
        $probeText = $probeProcess.StandardOutput.ReadToEnd()
        [void]$probeProcess.WaitForExit(20000)
        Write-Host ('DIAG stdin_probe ' + $probeText.Trim())
      }
      return [pscustomobject]@{ ok = $true; reason = $null; result = $parsed }
    } catch {
      return [pscustomobject]@{ ok = $false; reason = 'helper_invalid_json'; result = $null }
    }
  } catch {
    return [pscustomobject]@{ ok = $false; reason = (Get-ErrorCode $_.Exception); result = $null }
  } finally {
    $process.Dispose()
  }
}

function Write-SnapshotDiag {
  param([string]$Tag, [object]$SnapshotCall)
  if ($null -eq $SnapshotCall -or -not $SnapshotCall.ok) { Write-Diag $Tag ([ordered]@{ ok = $false; reason = [string]$SnapshotCall.reason }); return }
  $r = $SnapshotCall.result
  Write-Diag $Tag ([ordered]@{ status = [string]$r.status; role = [string]$r.role; bundleId = [string]$r.bundleId; secure = [bool]$r.secure; editable = [bool]$r.editable; terminal = [bool]$r.terminal; valueTooLarge = [bool]$r.valueTooLarge; hasSelection = ($null -ne $r.selection); hasHash = (-not [string]::IsNullOrWhiteSpace([string]$r.valueHash)) })
}

function Get-Sha256 {
  param([Parameter(Mandatory = $true)][AllowEmptyString()][string]$Text)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $bytes = $script:Utf8NoBom.GetBytes($Text)
    return ([System.BitConverter]::ToString($sha.ComputeHash($bytes)) -replace '-', '').ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }
}

function New-AxRequestJson {
  param(
    [Parameter(Mandatory = $true)][object]$Snapshot,
    [Parameter(Mandatory = $true)][string]$Text,
    [switch]$SecureBlankFixture
  )

  if ([string]$Snapshot.status -ne 'ok') { return $null }
  $selectionLocation = 0
  $selectionLength = 0
  $valueLength = 0
  $valueHash = $null
  if ($null -ne $Snapshot.selection) {
    $selectionLocation = [int]$Snapshot.selection.location
    $selectionLength = [int]$Snapshot.selection.length
  } elseif (-not $SecureBlankFixture) {
    return $null
  }
  if ($null -ne $Snapshot.valueLength) { $valueLength = [int]$Snapshot.valueLength }
  if (-not [string]::IsNullOrWhiteSpace([string]$Snapshot.valueHash)) {
    $valueHash = [string]$Snapshot.valueHash
  } elseif ($SecureBlankFixture) {
    # Secure snapshots intentionally omit value/hash/selection. The host independently proves this fixture is empty.
    $valueHash = Get-Sha256 ''
    $valueLength = 0
  } else {
    return $null
  }
  if ([string]::IsNullOrWhiteSpace([string]$Snapshot.token) -or [string]::IsNullOrWhiteSpace([string]$Snapshot.windowId) -or
      $null -eq $Snapshot.pid -or $null -eq $Snapshot.processStartMs) { return $null }

  # Property names and order mirror axInsertRequestBody in mac-ax-helper.ts.
  $request = [ordered]@{
    pid = [int]$Snapshot.pid
    processStartMs = [long]$Snapshot.processStartMs
    windowId = [string]$Snapshot.windowId
    token = [string]$Snapshot.token
    valueHash = $valueHash
    valueLength = $valueLength
    selectionLocation = $selectionLocation
    selectionLength = $selectionLength
    text = $Text
    allowPaste = $false
  }
  $shape = [ordered]@{}
  foreach ($key in $request.Keys) {
    $value = $request[$key]
    $shape[$key] = if ($null -eq $value) { 'null' } elseif ($value -is [string]) { 'string:' + $value.Length } else { $value.GetType().Name }
  }
  $shape['tokenShapeOk'] = ([string]$request.token -match '^[A-Za-z0-9_.:@-]{1,160}$')
  $shape['windowIdShapeOk'] = ([string]$request.windowId -match '^[A-Za-z0-9_.:@-]{1,160}$')
  $shape['hashShapeOk'] = ([string]$request.valueHash -match '^[0-9a-f]{64}$')
  Write-Diag 'request_shape' $shape
  return ConvertTo-Json -InputObject $request -Compress -Depth 4
}

function Get-ForegroundWindowHandle {
  return [WinInsertionE2ENative]::GetForegroundWindow()
}

function Activate-Window {
  param(
    [Parameter(Mandatory = $true)][IntPtr]$Handle,
    [int]$ProcessId = 0,
    [int]$TimeoutMs = 8000
  )

  if ($Handle -eq [IntPtr]::Zero -or -not [WinInsertionE2ENative]::IsWindow($Handle)) { return $false }
  [void][WinInsertionE2ENative]::ShowWindow($Handle, 9)
  $shell = $null
  try { $shell = New-Object -ComObject WScript.Shell } catch { }
  $limit = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  do {
    [void][WinInsertionE2ENative]::ForceForeground($Handle)
    Start-Sleep -Milliseconds 150
    if ((Get-ForegroundWindowHandle) -eq $Handle) {
      if ($null -ne $shell) { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($shell) }
      return $true
    }
    if ($null -ne $shell -and $ProcessId -gt 0) {
      try { [void]$shell.AppActivate($ProcessId) } catch { }
      Start-Sleep -Milliseconds 150
      if ((Get-ForegroundWindowHandle) -eq $Handle) {
        [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($shell)
        return $true
      }
    }
  } while ([DateTime]::UtcNow -lt $limit)
  if ($null -ne $shell) { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($shell) }
  return $false
}

function Get-WindowElement {
  param([Parameter(Mandatory = $true)][IntPtr]$Handle)
  try { return [System.Windows.Automation.AutomationElement]::FromHandle($Handle) } catch { return $null }
}

function Get-DescendantElements {
  param([Parameter(Mandatory = $true)][System.Windows.Automation.AutomationElement]$Root)
  try {
    return $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  } catch {
    return @()
  }
}

function Find-FieldElement {
  param(
    [Parameter(Mandatory = $true)][IntPtr]$WindowHandle,
    [Parameter(Mandatory = $true)][string]$NameOrId,
    [switch]$AllowPartial
  )

  $root = Get-WindowElement -Handle $WindowHandle
  if ($null -eq $root) { return $null }
  foreach ($element in (Get-DescendantElements -Root $root)) {
    try {
      if ($element.Current.ControlType -ne [System.Windows.Automation.ControlType]::Edit) { continue }
      $name = [string]$element.Current.Name
      $automationId = [string]$element.Current.AutomationId
      if ($name -eq $NameOrId -or $automationId -eq $NameOrId) { return $element }
      if ($AllowPartial -and ($name.Contains($NameOrId) -or $automationId.Contains($NameOrId))) { return $element }
    } catch { }
  }
  return $null
}

function Get-UiaTreeSummary {
  # Control types, class names, automation ids and supported text patterns only; element names/values are never read.
  param([Parameter(Mandatory = $true)][IntPtr]$WindowHandle, [int]$Limit = 40)
  $items = @()
  $root = Get-WindowElement -Handle $WindowHandle
  if ($null -eq $root) { return @('no_root_element') }
  foreach ($element in (Get-DescendantElements -Root $root)) {
    if ($items.Count -ge $Limit) { break }
    try {
      $hasText = $false; $hasValue = $false
      $pattern = $null
      if ($element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) { $hasText = $true }
      $pattern = $null
      if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) { $hasValue = $true }
      $items += ('{0}|{1}|{2}|text={3}|value={4}' -f $element.Current.ControlType.ProgrammaticName, $element.Current.ClassName, $element.Current.AutomationId, $hasText, $hasValue)
    } catch { $items += 'element_error' }
  }
  return $items
}

function Find-NotepadEditor {
  param([Parameter(Mandatory = $true)][IntPtr]$WindowHandle)
  $root = Get-WindowElement -Handle $WindowHandle
  if ($null -eq $root) { return $null }
  foreach ($element in (Get-DescendantElements -Root $root)) {
    try {
      $type = $element.Current.ControlType
      $className = [string]$element.Current.ClassName
      if ($className -in @('Edit', 'RichEditD2DPT', 'RICHEDIT50W') -and [int]$element.Current.NativeWindowHandle -ne 0) { return $element }
      if ($type -ne [System.Windows.Automation.ControlType]::Edit -and $type -ne [System.Windows.Automation.ControlType]::Document) { continue }
      $pattern = $null
      if ($element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) { return $element }
      $pattern = $null
      if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) { return $element }
    } catch { }
  }
  return $null
}

function Read-ElementText {
  param([Parameter(Mandatory = $true)][System.Windows.Automation.AutomationElement]$Element)
  $pattern = $null
  try {
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
      return [pscustomobject]@{ supported = $true; text = [string]$pattern.Current.Value; method = 'uia-value' }
    }
  } catch { }
  $pattern = $null
  try {
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
      $text = [string]$pattern.DocumentRange.GetText(1000000)
      return [pscustomobject]@{ supported = $true; text = $text; method = 'uia-text' }
    }
  } catch { }
  return [pscustomobject]@{ supported = $false; text = $null; method = 'none' }
}

function Wait-ForWindowHandle {
  param(
    [Parameter(Mandatory = $true)][System.Diagnostics.Process]$Process,
    [int]$TimeoutMs = 12000
  )
  $limit = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  do {
    try {
      $Process.Refresh()
      if ($Process.MainWindowHandle -ne [IntPtr]::Zero) { return $Process.MainWindowHandle }
    } catch { }
    Start-Sleep -Milliseconds 200
  } while ([DateTime]::UtcNow -lt $limit)
  return [IntPtr]::Zero
}

function Wait-ForHostWindow {
  param(
    [Parameter(Mandatory = $true)][int]$ProcessId,
    [int]$TimeoutMs = 12000
  )
  $limit = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  do {
    $handle = [WinInsertionE2ENative]::FindTopLevelWindow($ProcessId, 'Metis G24 E2E synthetic host')
    if ($handle -ne [IntPtr]::Zero) { return $handle }
    Start-Sleep -Milliseconds 150
  } while ([DateTime]::UtcNow -lt $limit)
  return [IntPtr]::Zero
}

function Start-TestHost {
  param([Parameter(Mandatory = $true)][string]$Label)
  $channel = Join-Path ([System.IO.Path]::GetTempPath()) ('metis-g24-host-' + $Label + '-' + [Guid]::NewGuid().ToString('N'))
  [void][System.IO.Directory]::CreateDirectory($channel)
  # The helper classifies powershell/cmd/conhost processes as terminals (correctly), so the WinForms fixture must not be
  # a process named powershell: run it from a renamed copy of the same Windows PowerShell binary.
  $hostExe = Join-Path $script:HostBinDir 'MetisG24Host.exe'
  if (-not [System.IO.File]::Exists($hostExe)) {
    [void][System.IO.Directory]::CreateDirectory($script:HostBinDir)
    [System.IO.File]::Copy($script:PowerShellExe, $hostExe, $true)
  }
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $hostExe
  $info.Arguments = '-NoProfile -NoLogo -NonInteractive -STA -ExecutionPolicy Bypass -File "' + $script:HostPath + '" -ChannelPath "' + $channel + '"'
  $info.WorkingDirectory = $script:RepoRoot
  # No shell-execute and no console window: a SW_HIDE startup hint would also hide the first WinForms window.
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $process = [System.Diagnostics.Process]::Start($info)
  $script:HostProcesses.Add($process)
  $handle = Wait-ForHostWindow -ProcessId $process.Id -TimeoutMs 20000
  if ($handle -eq [IntPtr]::Zero) {
    $exited = $false
    $exitCode = $null
    try { $exited = [bool]$process.HasExited; if ($exited) { $exitCode = [int]$process.ExitCode } } catch { }
    $hostError = ''
    $errorFile = Join-Path $channel 'host-error.txt'
    try { if ([System.IO.File]::Exists($errorFile)) { $hostError = [System.IO.File]::ReadAllText($errorFile) } } catch { }
    Write-Diag 'host_window_unavailable' ([ordered]@{ label = $Label; exited = $exited; exitCode = $exitCode; hostError = $hostError; windows = @(Get-VisibleWindowsForProcess -ProcessIds @([int]$process.Id)) })
    throw 'host_window_unavailable'
  }
  return [pscustomobject]@{ process = $process; handle = $handle; channel = $channel; pid = [int]$process.Id }
}

function Stop-TestHost {
  param([object]$TestHost)
  if ($null -eq $TestHost -or $null -eq $TestHost.process) { return }
  try {
    if (-not $TestHost.process.HasExited) {
      [void]$TestHost.process.CloseMainWindow()
      if (-not $TestHost.process.WaitForExit(1200)) { $TestHost.process.Kill() }
      $TestHost.process.WaitForExit()
    }
  } catch { }
  try { $TestHost.process.Dispose() } catch { }
  try { if ([System.IO.Directory]::Exists($TestHost.channel)) { [System.IO.Directory]::Delete($TestHost.channel, $true) } } catch { }
}

function Read-HostState {
  param(
    [Parameter(Mandatory = $true)][object]$TestHost,
    [int]$TimeoutMs = 6000,
    [string]$Focus = '',
    [string]$SetText = ''
  )

  $requestPath = Join-Path $TestHost.channel 'request.json'
  $responsePath = Join-Path $TestHost.channel 'response.json'
  $id = [Guid]::NewGuid().ToString('N')
  if ([System.IO.File]::Exists($responsePath)) { [System.IO.File]::Delete($responsePath) }
  $body = ConvertTo-Json -InputObject ([ordered]@{ id = $id; focus = $Focus; setText = $SetText }) -Compress -Depth 2
  [System.IO.File]::WriteAllText($requestPath, $body, $script:Utf8NoBom)
  $limit = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  do {
    if ([System.IO.File]::Exists($responsePath)) {
      try {
        $state = [System.IO.File]::ReadAllText($responsePath) | ConvertFrom-Json
        if ([string]$state.id -eq $id) { return $state }
      } catch { }
    }
    Start-Sleep -Milliseconds 100
  } while ([DateTime]::UtcNow -lt $limit)
  return $null
}

function Set-FieldFocus {
  # The host focuses its own real control (Win32 SetFocus inside the host process); the driver only brings the
  # window to the foreground and confirms it. This does not depend on UI Automation proxies being available.
  param(
    [Parameter(Mandatory = $true)][object]$TestHost,
    [Parameter(Mandatory = $true)][string]$FieldId,
    [int]$TimeoutMs = 5000
  )
  if (-not (Activate-Window -Handle $TestHost.handle -ProcessId $TestHost.pid)) {
    Write-Diag 'activate_failed' ([ordered]@{ field = $FieldId; target = [WinInsertionE2ENative]::DescribeWindow($TestHost.handle); foreground = [WinInsertionE2ENative]::DescribeWindow([WinInsertionE2ENative]::GetForegroundWindow()) })
    return $null
  }
  $state = Read-HostState -TestHost $TestHost -Focus $FieldId
  if ($null -eq $state) {
    Write-Diag 'host_focus_no_response' ([ordered]@{ field = $FieldId })
    return $null
  }
  $limit = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  do {
    if ((Get-ForegroundWindowHandle) -eq $TestHost.handle) { return [pscustomobject]@{ focused = $true; field = $FieldId; hostFocused = [string]$state.focused } }
    [void][WinInsertionE2ENative]::ForceForeground($TestHost.handle)
    Start-Sleep -Milliseconds 150
  } while ([DateTime]::UtcNow -lt $limit)
  Write-Diag 'field_focus_failed' ([ordered]@{ field = $FieldId; hostFocused = [string]$state.focused; foreground = [WinInsertionE2ENative]::DescribeWindow([WinInsertionE2ENative]::GetForegroundWindow()) })
  return $null
}

function Set-UiValue {
  param(
    [Parameter(Mandatory = $true)][System.Windows.Automation.AutomationElement]$Element,
    [Parameter(Mandatory = $true)][string]$Value
  )
  $pattern = $null
  if (-not $Element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) { return $false }
  try { $pattern.SetValue($Value); return $true } catch { return $false }
}

function Invoke-HostFieldInsert {
  param(
    [Parameter(Mandatory = $true)][object]$TestHost,
    [Parameter(Mandatory = $true)][string]$FieldId,
    [Parameter(Mandatory = $true)][string]$Text,
    [scriptblock]$AfterSnapshot,
    [switch]$SecureBlankFixture
  )

  $element = Set-FieldFocus -TestHost $TestHost -FieldId $FieldId
  if ($null -eq $element) {
    return [pscustomobject]@{ snapshot = $null; insert = $null; reason = 'field_focus_unavailable'; requestBuilt = $false }
  }
  $snapshotCall = Invoke-WinAx -Command 'ax-focus-snapshot'
  Write-SnapshotDiag -Tag ('snapshot_' + $FieldId) -SnapshotCall $snapshotCall
  if (-not $snapshotCall.ok -or [string]$snapshotCall.result.status -ne 'ok') {
    return [pscustomobject]@{ snapshot = $snapshotCall; insert = $null; reason = $(if ($snapshotCall.ok) { 'snapshot_no_focus' } else { $snapshotCall.reason }); requestBuilt = $false }
  }
  $requestJson = New-AxRequestJson -Snapshot $snapshotCall.result -Text $Text -SecureBlankFixture:$SecureBlankFixture
  if ($null -eq $requestJson) {
    return [pscustomobject]@{ snapshot = $snapshotCall; insert = $null; reason = 'snapshot_missing_request_fields'; requestBuilt = $false }
  }
  if ($null -ne $AfterSnapshot) {
    try { & $AfterSnapshot $TestHost $snapshotCall.result | Out-Null } catch {
      return [pscustomobject]@{ snapshot = $snapshotCall; insert = $null; reason = (Get-ErrorCode $_.Exception); requestBuilt = $true }
    }
  }
  $insertCall = Invoke-WinAx -Command 'ax-insert' -RequestJson $requestJson
  $reason = if ($insertCall.ok) { $null } else { $insertCall.reason }
  return [pscustomobject]@{ snapshot = $snapshotCall; insert = $insertCall; reason = $reason; requestBuilt = $true }
}

function Get-ActionObservation {
  param([object]$Action, [string]$Landing = 'unknown', [string]$Readback = 'none')
  if ($null -eq $Action -or $null -eq $Action.insert) {
    $reason = 'insert_not_run'
    if ($null -ne $Action -and -not [string]::IsNullOrWhiteSpace([string]$Action.reason)) { $reason = [string]$Action.reason }
    return New-Observation -HelperCall $null -Landing $Landing -Readback $Readback -FallbackReason $reason
  }
  return New-Observation -HelperCall $Action.insert -Landing $Landing -Readback $Readback -FallbackReason 'helper_not_run'
}

function Get-ObservationWithChecks {
  param([object]$Observation, [object[]]$Checks)
  $copy = [ordered]@{}
  foreach ($key in $Observation.Keys) { $copy[$key] = $Observation[$key] }
  $copy['checks'] = @($Checks)
  return $copy
}

function Send-Key {
  param([Parameter(Mandatory = $true)][ValidateRange(1, 65535)][int]$VirtualKey, [switch]$KeyUp)
  $accepted = [WinInsertionE2ENative]::SendKey([uint16]$VirtualKey, [bool]$KeyUp)
  return ($accepted -eq 1)
}

function Invoke-NotepadNewDocument {
  # Create a known-empty real document even if the runner image restored an earlier Notepad tab.
  [void](Send-Key -VirtualKey 0x11)
  try {
    [void](Send-Key -VirtualKey 0x4E)
    Start-Sleep -Milliseconds 100
    [void](Send-Key -VirtualKey 0x4E -KeyUp)
  } finally {
    [void](Send-Key -VirtualKey 0x11 -KeyUp)
  }
  Start-Sleep -Milliseconds 500
}

function Get-NotepadEditorText {
  param([Parameter(Mandatory = $true)][IntPtr]$WindowHandle)
  $element = $null
  try {
    $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -ne $focused -and [int]$focused.Current.ProcessId -eq [WinInsertionE2ENative]::WindowProcessId($WindowHandle)) {
      $type = $focused.Current.ControlType
      if ($type -eq [System.Windows.Automation.ControlType]::Edit -or $type -eq [System.Windows.Automation.ControlType]::Document) { $element = $focused }
    }
  } catch { }
  if ($null -eq $element) { $element = Find-NotepadEditor -WindowHandle $WindowHandle }
  if ($null -eq $element) { return [pscustomobject]@{ element = $null; supported = $false; text = $null; method = 'none' } }
  $pattern = $null
  try {
    if ($element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
      $text = [string]$pattern.DocumentRange.GetText(1000000)
      return [pscustomobject]@{ element = $element; supported = $true; text = $text; method = 'uia-text' }
    }
  } catch { }
  $value = Read-ElementText -Element $element
  if (-not $value.supported) {
    try {
      $native = [int]$element.Current.NativeWindowHandle
      if ($native -ne 0) { return [pscustomobject]@{ element = $element; supported = $true; text = [WinInsertionE2ENative]::GetControlText([IntPtr]$native); method = 'win32-wm_gettext' } }
    } catch { }
  }
  return [pscustomobject]@{ element = $element; supported = $value.supported; text = $value.text; method = $value.method }
}

function Wait-NotepadText {
  param([IntPtr]$WindowHandle, [string]$Expected, [int]$TimeoutMs = 4000)
  $limit = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  $last = Get-NotepadEditorText -WindowHandle $WindowHandle
  do {
    if ($last.supported -and [string]$last.text -ceq $Expected) { return $last }
    Start-Sleep -Milliseconds 120
    $last = Get-NotepadEditorText -WindowHandle $WindowHandle
  } while ([DateTime]::UtcNow -lt $limit)
  return $last
}

function Wait-ElementText {
  param(
    [IntPtr]$WindowHandle,
    [string]$FieldId,
    [string]$Expected,
    [int]$TimeoutMs = 4000
  )
  $limit = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  $last = [pscustomobject]@{ supported = $false; text = $null; method = 'none' }
  do {
    $element = Find-FieldElement -WindowHandle $WindowHandle -NameOrId $FieldId
    if ($null -ne $element) { $last = Read-ElementText -Element $element }
    if ($last.supported -and [string]$last.text -ceq $Expected) { return $last }
    Start-Sleep -Milliseconds 120
  } while ([DateTime]::UtcNow -lt $limit)
  return $last
}

function Find-EdgePath {
  $paths = @(
    (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
    (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe')
  )
  foreach ($path in $paths) { if ($path -and [System.IO.File]::Exists($path)) { return $path } }
  return $null
}

function Find-EdgeWindow {
  param([string]$Title, [int]$TimeoutMs = 15000)
  $limit = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  do {
    foreach ($process in (Get-Process -Name msedge -ErrorAction SilentlyContinue)) {
      try {
        $process.Refresh()
        if ($process.MainWindowHandle -ne [IntPtr]::Zero -and $process.MainWindowTitle.Contains($Title)) { return $process }
      } catch { }
    }
    Start-Sleep -Milliseconds 250
  } while ([DateTime]::UtcNow -lt $limit)
  return $null
}

function Get-ConsoleText {
  param([Parameter(Mandatory = $true)][IntPtr]$WindowHandle)
  $root = Get-WindowElement -Handle $WindowHandle
  if ($null -eq $root) { return [pscustomobject]@{ supported = $false; text = $null; method = 'none' } }
  $candidates = @($root) + @(Get-DescendantElements -Root $root)
  foreach ($element in $candidates) {
    try {
      $type = $element.Current.ControlType
      if ($type -ne [System.Windows.Automation.ControlType]::Document -and $type -ne [System.Windows.Automation.ControlType]::Edit -and $type -ne [System.Windows.Automation.ControlType]::Pane) { continue }
      $value = Read-ElementText -Element $element
      if ($value.supported) { return [pscustomobject]@{ supported = $true; text = [string]$value.text; method = $value.method } }
    } catch { }
  }
  return [pscustomobject]@{ supported = $false; text = $null; method = 'none' }
}

function Get-PromptCount {
  param([string]$Text)
  if ([string]::IsNullOrEmpty($Text)) { return 0 }
  return [regex]::Matches($Text, '(?m)^\s*PS [^\r\n>]*>').Count
}

function Get-LineCount {
  param([string]$Text)
  if ($null -eq $Text) { return 0 }
  return [regex]::Split($Text, '\r\n|\n|\r').Length
}

function Register-NewProcesses {
  param([int[]]$BeforeIds, [string]$ProcessName)
  foreach ($process in (Get-Process -Name $ProcessName -ErrorAction SilentlyContinue)) {
    if ($BeforeIds -notcontains [int]$process.Id) { [void]$script:ExternalProcessIds.Add([int]$process.Id) }
  }
}

function Stop-TrackedProcesses {
  foreach ($pidValue in @($script:ExternalProcessIds)) {
    try { Stop-Process -Id $pidValue -Force -ErrorAction SilentlyContinue } catch { }
  }
  $script:ExternalProcessIds.Clear()
}

function Record-CaseError {
  param([string]$CaseId, [bool]$Required, [object]$Expected, [object]$ErrorRecord)
  $observed = New-NotRunObservation -Reason (Get-ErrorCode $ErrorRecord.Exception)
  $observed['diag'] = Get-ErrorDetail $ErrorRecord
  Add-CaseReceipt -CaseId $CaseId -Required $Required -Expected $Expected -Observed $observed -Pass $false
}

try {
  if (-not [System.IO.File]::Exists($script:PowerShellExe) -or -not [System.IO.File]::Exists($script:HelperPath)) {
    throw 'required_windows_powershell_or_helper_missing'
  }

  $notepadCommand = Get-Command 'notepad.exe' -ErrorAction SilentlyContinue
  $notepadSource = ''
  if ($null -ne $notepadCommand) { $notepadSource = [string]$notepadCommand.Source }
  $notepadPackage = ''
  try { $notepadPackage = [string](@(Get-AppxPackage -Name 'Microsoft.WindowsNotepad' -ErrorAction SilentlyContinue | ForEach-Object { $_.Version }) -join ',') } catch { }
  Write-Diag 'environment' ([ordered]@{
      osVersion = [string][Environment]::OSVersion.Version
      userInteractive = [Environment]::UserInteractive
      sessionId = [int][System.Diagnostics.Process]::GetCurrentProcess().SessionId
      psVersion = [string]$PSVersionTable.PSVersion
      foregroundWindow = ([WinInsertionE2ENative]::GetForegroundWindow()).ToInt64()
      notepadCommand = $notepadSource
      notepadSystem32 = [System.IO.File]::Exists((Join-Path $env:SystemRoot 'System32\notepad.exe'))
      notepadAppxVersion = $notepadPackage
      edgePath = [string](Find-EdgePath)
      codeOnPath = ($null -ne (Get-Command code -ErrorAction SilentlyContinue))
    })

  # UI Automation proxy probe: does a fresh client see classic Win32 controls as Edit with ValuePattern, with and
  # without the managed client-side providers? Diagnostics only; no case outcome depends on it.
  $probeHost = $null
  try {
    $probeHost = Start-TestHost -Label 'probe'
    $probePath = Join-Path $script:RepoRoot 'scripts\qa\win-insertion-e2e-probe.ps1'
    foreach ($probeMode in @('plain', 'providers')) {
      $probeOutput = & $script:PowerShellExe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $probePath -TargetPid $probeHost.pid -Mode $probeMode 2>&1
      Write-Host ('DIAG uia_probe_' + $probeMode + ' ' + (($probeOutput | Out-String).Trim()))
    }
  } catch { Write-Diag 'uia_probe_error' ([ordered]@{ detail = (Get-ErrorDetail $_) }) }
  finally { if ($null -ne $probeHost) { Stop-TestHost -TestHost $probeHost } }

  # C1 — Notepad, empty document, independently read with UI Automation.
  $c1Expected = [ordered]@{ outcome = @('verified', 'unverified'); method = 'ax'; terminal = $false; attempted = $true; landing = 'exact'; required = $true }
  $notepad = $null
  try {
    $notepad = Start-Process -FilePath 'notepad.exe' -PassThru
    [void]$script:ExternalProcessIds.Add([int]$notepad.Id)
    $notepadHandle = Wait-ForWindowHandle -Process $notepad -TimeoutMs 15000
    if ($notepadHandle -eq [IntPtr]::Zero) {
      # notepad.exe may be a launcher stub on newer images; fall back to any Notepad process window.
      $fallbackLimit = [DateTime]::UtcNow.AddSeconds(15)
      do {
        foreach ($candidate in @(Get-Process -Name 'Notepad' -ErrorAction SilentlyContinue)) {
          try { $candidate.Refresh(); if ($candidate.MainWindowHandle -ne [IntPtr]::Zero) { $notepadHandle = $candidate.MainWindowHandle; [void]$script:ExternalProcessIds.Add([int]$candidate.Id); break } } catch { }
        }
        if ($notepadHandle -ne [IntPtr]::Zero) { break }
        Start-Sleep -Milliseconds 300
      } while ([DateTime]::UtcNow -lt $fallbackLimit)
    }
    $notepadPid = if ($notepadHandle -ne [IntPtr]::Zero) { [WinInsertionE2ENative]::WindowProcessId($notepadHandle) } else { 0 }
    if ($notepadHandle -eq [IntPtr]::Zero -or -not (Activate-Window -Handle $notepadHandle -ProcessId $notepadPid)) { throw 'notepad_window_unavailable' }
    [void]$script:ExternalProcessIds.Add($notepadPid)
    Invoke-NotepadNewDocument
    $editor = $null
    $editorLimit = [DateTime]::UtcNow.AddSeconds(15)
    do {
      $editor = Find-NotepadEditor -WindowHandle $notepadHandle
      if ($null -ne $editor) { break }
      Start-Sleep -Milliseconds 400
    } while ([DateTime]::UtcNow -lt $editorLimit)
    if ($null -eq $editor) {
      Write-Diag 'notepad_editor_unavailable' ([ordered]@{ launchedPid = [int]$notepad.Id; windowPid = $notepadPid; foreground = ([WinInsertionE2ENative]::GetForegroundWindow()).ToInt64(); handle = $notepadHandle.ToInt64(); windows = @(Get-VisibleWindowsForProcess -ProcessIds @([int]$notepad.Id, $notepadPid)); tree = @(Get-UiaTreeSummary -WindowHandle $notepadHandle) })
      throw 'notepad_editor_unavailable'
    }
    try { $editor.SetFocus() } catch { Write-Diag 'notepad_setfocus' ([ordered]@{ detail = (Get-ErrorDetail $_) }) }
    Start-Sleep -Milliseconds 150
    $initial = Get-NotepadEditorText -WindowHandle $notepadHandle
    if (-not $initial.supported -or [string]$initial.text -cne '') { throw 'notepad_empty_document_unverified' }
    $snapshot = Invoke-WinAx -Command 'ax-focus-snapshot'
    Write-SnapshotDiag -Tag 'snapshot_notepad' -SnapshotCall $snapshot
    $requestJson = if ($snapshot.ok -and [string]$snapshot.result.status -eq 'ok') { New-AxRequestJson -Snapshot $snapshot.result -Text 'Metis synthetic Notepad phrase 012345' } else { $null }
    $insert = if ($null -ne $requestJson) { Invoke-WinAx -Command 'ax-insert' -RequestJson $requestJson } else { $null }
    $landing = Wait-NotepadText -WindowHandle $notepadHandle -Expected 'Metis synthetic Notepad phrase 012345'
    $landed = $landing.supported -and [string]$landing.text -ceq 'Metis synthetic Notepad phrase 012345'
    $observation = New-Observation -HelperCall $insert -Landing $(if ($landed) { 'exact' } else { 'not_landed' }) -Readback $landing.method -FallbackReason $(if ($null -eq $insert) { 'snapshot_or_request_unavailable' } else { 'helper_failed' })
    $outcomeOkay = $observation.outcome -eq 'verified' -or ($observation.outcome -eq 'unverified' -and $observation.reason -eq $null -and $landing.method -in @('uia-text', 'win32-wm_gettext'))
    $truthful = $observation.method -eq 'ax' -and -not $observation.terminal -and $observation.attempted
    $pass = $landed -and $outcomeOkay -and $truthful
    Add-CaseReceipt -CaseId 'C1' -Required $true -Expected $c1Expected -Observed $observation -Pass $pass
  } catch { Record-CaseError -CaseId 'C1' -Required $true -Expected $c1Expected -ErrorRecord $_ }
  finally { if ($null -ne $notepad) { try { if (-not $notepad.HasExited) { Stop-Process -Id $notepad.Id -Force -ErrorAction SilentlyContinue } } catch { } } }

  # C1b — WinForms single-line and multi-line controls; read through the host's real Text properties.
  $c1bExpected = [ordered]@{ outcome = 'verified'; method = 'ax'; terminal = $false; attempted = $true; landing = 'exact'; subcases = 2; required = $true }
  $testHost = $null
  try {
    $testHost = Start-TestHost -Label 'c1b'
    $singleText = 'Metis synthetic single-line 012345'
    $singleAction = Invoke-HostFieldInsert -TestHost $testHost -FieldId 'singleLineBox' -Text $singleText
    $singleState = Read-HostState -TestHost $testHost
    $singleLanded = $null -ne $singleState -and [string]$singleState.singleLine -ceq $singleText
    $singleObservation = Get-ActionObservation -Action $singleAction -Landing $(if ($singleLanded) { 'exact' } else { 'not_landed' }) -Readback 'host-control-text'

    $multiText = 'Ol' + [char]0x00E1 + ' ' + [char]0x2014 + ' ' + [char]0x6E2C + [char]0x8A66 + ' ' + [char]0x2713
    $multiAction = Invoke-HostFieldInsert -TestHost $testHost -FieldId 'multiLineBox' -Text $multiText
    $multiState = Read-HostState -TestHost $testHost
    $multiLanded = $null -ne $multiState -and [string]$multiState.multiLine -ceq $multiText
    $multiObservation = Get-ActionObservation -Action $multiAction -Landing $(if ($multiLanded) { 'exact' } else { 'not_landed' }) -Readback 'host-control-text'

    $observed = New-CombinedObservation -Observations @($singleObservation, $multiObservation) -Landing $(if ($singleLanded -and $multiLanded) { 'exact' } else { 'partial_or_not_landed' }) -Readback 'host-control-text'
    $pass = $singleLanded -and $multiLanded -and $singleObservation.outcome -eq 'verified' -and $multiObservation.outcome -eq 'verified' -and
      $singleObservation.method -eq 'ax' -and $multiObservation.method -eq 'ax' -and -not $singleObservation.terminal -and -not $multiObservation.terminal -and
      $singleObservation.attempted -and $multiObservation.attempted
    Add-CaseReceipt -CaseId 'C1b' -Required $true -Expected $c1bExpected -Observed $observed -Pass $pass
  } catch { Record-CaseError -CaseId 'C1b' -Required $true -Expected $c1bExpected -ErrorRecord $_ }
  finally { Stop-TestHost -TestHost $testHost }

  # C1c — optional Edge local-file input and textarea, plus C9's different-window non-misinsert guard.
  $c1cRequired = $false
  $c1cExpected = [ordered]@{ outcome = @('verified', 'unverified'); method = 'ax'; terminal = $false; attempted = $true; landing = 'exact'; subcases = 2; optional = $true }
  $edgeProcess = $null
  $decoy = $null
  $pageDir = $null
  $c1cRecorded = $false
  $c9Recorded = $false
  $c1cObserved = New-NotRunObservation -Reason 'edge_unavailable'
  $c1cPass = $false
  $c9Observed = New-NotRunObservation -Reason 'edge_case_not_run'
  $c9Pass = $false
  $edgeInputObservation = $null
  $edgeTextareaObservation = $null
  $edgeInputLanded = $false
  $edgeTextareaLanded = $false
  $edgeObservations = @()
  $partialObservations = @()
  try {
    $edgePath = Find-EdgePath
    if ($null -eq $edgePath) { throw 'edge_not_installed' }
    $decoy = Start-TestHost -Label 'c1c-decoy'
    $pageDir = Join-Path ([System.IO.Path]::GetTempPath()) ('metis-g24-edge-' + [Guid]::NewGuid().ToString('N'))
    [void][System.IO.Directory]::CreateDirectory($pageDir)
    $pagePath = Join-Path $pageDir 'insertion-e2e.html'
    $html = '<!doctype html><html><head><meta charset="utf-8"><title>Metis G24 E2E</title></head><body><label>Input <input id="e2e-input" aria-label="E2E browser input"></label><label>Textarea <textarea id="e2e-textarea" aria-label="E2E browser textarea"></textarea></label></body></html>'
    [System.IO.File]::WriteAllText($pagePath, $html, $script:Utf8NoBom)
    $uri = ([System.Uri]::new($pagePath)).AbsoluteUri
    $beforeEdge = @(Get-Process -Name msedge -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.Id })
    $edgeProfile = Join-Path $pageDir 'profile'
    $edgeInfo = New-Object System.Diagnostics.ProcessStartInfo
    $edgeInfo.FileName = $edgePath
    $edgeInfo.Arguments = '--user-data-dir="' + $edgeProfile + '" --no-first-run --new-window "' + $uri + '"'
    $edgeInfo.UseShellExecute = $true
    $edgeInfo.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Normal
    $edgeProcess = [System.Diagnostics.Process]::Start($edgeInfo)
    Start-Sleep -Milliseconds 500
    Register-NewProcesses -BeforeIds $beforeEdge -ProcessName 'msedge'
    $edgeWindow = Find-EdgeWindow -Title 'Metis G24 E2E' -TimeoutMs 20000
    if ($null -eq $edgeWindow) {
      Write-Diag 'edge_window_unavailable' ([ordered]@{ launchedPid = [int]$edgeProcess.Id; exited = [bool]$edgeProcess.HasExited; processes = @(Get-Process -Name msedge -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.Id }).Count; windows = @(Get-VisibleWindowsForProcess -ProcessIds @(Get-Process -Name msedge -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.Id }) | Where-Object { $_ -like 'Chrome_WidgetWin*visible=True*' }) })
      throw 'edge_window_unavailable'
    }
    Register-NewProcesses -BeforeIds $beforeEdge -ProcessName 'msedge'
    $edgeHandle = $edgeWindow.MainWindowHandle
    if (-not (Activate-Window -Handle $edgeHandle -ProcessId $edgeWindow.Id)) { throw 'edge_activation_failed' }

    $edgeInputText = 'Metis synthetic browser input'
    $edgeInputElement = $null
    $focusLimit = [DateTime]::UtcNow.AddSeconds(8)
    do {
      $edgeInputElement = Find-FieldElement -WindowHandle $edgeHandle -NameOrId 'E2E browser input'
      if ($null -ne $edgeInputElement) { break }
      Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $focusLimit)
    if ($null -eq $edgeInputElement) { throw 'edge_input_uia_unavailable' }
    $edgeInputElement.SetFocus()
    Start-Sleep -Milliseconds 200
    $edgeInputSnapshot = Invoke-WinAx -Command 'ax-focus-snapshot'
    Write-SnapshotDiag -Tag 'snapshot_edge_input' -SnapshotCall $edgeInputSnapshot
    $edgeInputRequest = if ($edgeInputSnapshot.ok -and [string]$edgeInputSnapshot.result.status -eq 'ok') { New-AxRequestJson -Snapshot $edgeInputSnapshot.result -Text $edgeInputText } else { $null }
    $edgeInputInsert = if ($null -ne $edgeInputRequest) { Invoke-WinAx -Command 'ax-insert' -RequestJson $edgeInputRequest } else { $null }
    $edgeInputReadback = Wait-ElementText -WindowHandle $edgeHandle -FieldId 'E2E browser input' -Expected $edgeInputText
    $edgeInputLanded = $edgeInputReadback.supported -and [string]$edgeInputReadback.text -ceq $edgeInputText
    $edgeInputObservation = New-Observation -HelperCall $edgeInputInsert -Landing $(if ($edgeInputLanded) { 'exact' } else { 'not_landed' }) -Readback $edgeInputReadback.method -FallbackReason 'edge_input_snapshot_or_insert_unavailable'

    $edgeTextareaText = 'Metis synthetic browser textarea'
    $edgeTextareaElement = Find-FieldElement -WindowHandle $edgeHandle -NameOrId 'E2E browser textarea'
    if ($null -eq $edgeTextareaElement) { throw 'edge_textarea_uia_unavailable' }
    $edgeTextareaElement.SetFocus()
    Start-Sleep -Milliseconds 200
    $edgeTextareaSnapshot = Invoke-WinAx -Command 'ax-focus-snapshot'
    $edgeTextareaRequest = if ($edgeTextareaSnapshot.ok -and [string]$edgeTextareaSnapshot.result.status -eq 'ok') { New-AxRequestJson -Snapshot $edgeTextareaSnapshot.result -Text $edgeTextareaText } else { $null }
    $edgeTextareaInsert = if ($null -ne $edgeTextareaRequest) { Invoke-WinAx -Command 'ax-insert' -RequestJson $edgeTextareaRequest } else { $null }
    $edgeTextareaReadback = Wait-ElementText -WindowHandle $edgeHandle -FieldId 'E2E browser textarea' -Expected $edgeTextareaText
    $edgeTextareaLanded = $edgeTextareaReadback.supported -and [string]$edgeTextareaReadback.text -ceq $edgeTextareaText
    $edgeTextareaObservation = New-Observation -HelperCall $edgeTextareaInsert -Landing $(if ($edgeTextareaLanded) { 'exact' } else { 'not_landed' }) -Readback $edgeTextareaReadback.method -FallbackReason 'edge_textarea_snapshot_or_insert_unavailable'

    $decoyState = Read-HostState -TestHost $decoy
    $decoyUnchanged = $null -ne $decoyState -and [string]$decoyState.singleLine -ceq '' -and [string]$decoyState.multiLine -ceq ''
    $edgeObservations = @($edgeInputObservation, $edgeTextareaObservation)
    $edgeSubcasesPass = @($edgeObservations | Where-Object { $_.outcome -in @('verified', 'unverified') -and $_.method -eq 'ax' -and -not $_.terminal -and $_.attempted }).Count -eq 2
    $c1cPass = $edgeInputLanded -and $edgeTextareaLanded -and $edgeSubcasesPass -and $decoyUnchanged
    $c1cObserved = New-CombinedObservation -Observations @($edgeInputObservation, $edgeTextareaObservation) -Landing $(if ($edgeInputLanded -and $edgeTextareaLanded) { 'exact' } else { 'partial_or_not_landed' }) -Readback 'uia-value-or-text'
    $c1cObserved = Get-ObservationWithChecks -Observation $c1cObserved -Checks @([ordered]@{ inputLanded = $edgeInputLanded; textareaLanded = $edgeTextareaLanded; differentWindowUnchanged = $decoyUnchanged })
    Add-CaseReceipt -CaseId 'C1c' -Required $c1cRequired -Expected $c1cExpected -Observed $c1cObserved -Pass $c1cPass
    $c1cRecorded = $true

    # C9 — Edge/Chromium must never deliver either phrase to a different active window.
    $edgeAttempted = [bool](@($edgeObservations | Where-Object { $_.attempted }).Count -gt 0)
    $c9Expected = [ordered]@{ outcome = 'no_misinsert'; method = 'host-control-text'; terminal = $false; attempted = $edgeAttempted; landing = 'different_window_unchanged'; required = $true }
    $c9Observed = [ordered]@{ outcome = $(if ($decoyUnchanged) { 'no_misinsert' } else { 'different_window_changed' }); reason = $(if ($decoyUnchanged) { $null } else { 'different_window_changed' }); method = 'host-control-text'; terminal = $false; attempted = $edgeAttempted; landing = $(if ($decoyUnchanged) { 'different_window_unchanged' } else { 'different_window_changed' }); readback = 'host-control-text'; differentWindowUnchanged = $decoyUnchanged }
    $c9Pass = $decoyUnchanged
    Add-CaseReceipt -CaseId 'C9' -Required $true -Expected $c9Expected -Observed $c9Observed -Pass $c9Pass
    $c9Recorded = $true
  } catch {
    $reason = Get-ErrorCode $_.Exception
    $edgeDiag = Get-ErrorDetail $_
    Write-Diag 'c1c_error' ([ordered]@{ detail = $edgeDiag })
    if (-not $c1cRecorded) {
      $partialObservations = @(@($edgeInputObservation, $edgeTextareaObservation) | Where-Object { $null -ne $_ })
      if ($partialObservations.Count -gt 0) {
        $landing = if ($edgeInputLanded -and $edgeTextareaLanded) { 'exact' } elseif ($edgeInputLanded -or $edgeTextareaLanded) { 'partial' } else { 'not_landed' }
        $c1cObserved = New-CombinedObservation -Observations $partialObservations -Landing $landing -Readback 'uia-value-or-text'
        $c1cObserved['harnessError'] = $reason
      } else {
        $c1cObserved = New-NotRunObservation -Reason $reason
        $c1cObserved['diag'] = $edgeDiag
      }
      Add-CaseReceipt -CaseId 'C1c' -Required $false -Expected $c1cExpected -Observed $c1cObserved -Pass $false
      $c1cRecorded = $true
    }
    if (-not $c9Recorded) {
      if ($partialObservations.Count -eq 0 -and @($edgeObservations).Count -gt 0) { $partialObservations = @($edgeObservations) }
      $partialAttempted = [bool](@($partialObservations | Where-Object { $_.attempted }).Count -gt 0)
      $partialDecoy = if ($null -ne $decoy) { Read-HostState -TestHost $decoy } else { $null }
      if ($null -ne $partialDecoy) {
        $partialUnchanged = [string]$partialDecoy.singleLine -ceq '' -and [string]$partialDecoy.multiLine -ceq ''
        $c9Expected = [ordered]@{ outcome = 'no_misinsert'; method = 'host-control-text'; terminal = $false; attempted = $partialAttempted; landing = 'different_window_unchanged'; required = $true }
        $c9Observed = [ordered]@{ outcome = $(if ($partialUnchanged) { 'no_misinsert' } else { 'different_window_changed' }); reason = $(if ($partialUnchanged) { $reason } else { 'different_window_changed' }); method = 'host-control-text'; terminal = $false; attempted = $partialAttempted; landing = $(if ($partialUnchanged) { 'different_window_unchanged' } else { 'different_window_changed' }); readback = 'host-control-text'; differentWindowUnchanged = $partialUnchanged; harnessError = $reason }
        Add-CaseReceipt -CaseId 'C9' -Required $true -Expected $c9Expected -Observed $c9Observed -Pass $partialUnchanged
      } else {
        $c9Expected = [ordered]@{ outcome = 'no_misinsert'; method = 'host-control-text'; terminal = $false; attempted = $partialAttempted; landing = 'different_window_unchanged'; optional = $true }
        $c9Observed = New-NotRunObservation -Reason ('C1c_' + $reason)
        Add-CaseReceipt -CaseId 'C9' -Required $false -Expected $c9Expected -Observed $c9Observed -Pass $false
      }
      $c9Recorded = $true
    }
  } finally {
    Stop-TestHost -TestHost $decoy
    if ($null -ne $edgeProcess) { try { if (-not $edgeProcess.HasExited) { $edgeProcess.Kill() } } catch { } }
    if ($null -ne $pageDir) { try { if ([System.IO.Directory]::Exists($pageDir)) { [System.IO.Directory]::Delete($pageDir, $true) } } catch { } }
    Stop-TrackedProcesses
  }

  # C2 — password and PIN fields are refused before reading or typing; host reports only password length.
  $c2Expected = [ordered]@{ outcome = 'refused'; reason = 'secure_field'; method = 'none'; terminal = $false; attempted = $false; landing = 'unchanged_empty'; subcases = 2; required = $true }
  $testHost = $null
  try {
    $testHost = Start-TestHost -Label 'c2'
    $passwordAction = Invoke-HostFieldInsert -TestHost $testHost -FieldId 'passwordBox' -Text 'Metis synthetic password marker' -SecureBlankFixture
    $pinAction = Invoke-HostFieldInsert -TestHost $testHost -FieldId 'pinBox' -Text 'Metis synthetic PIN marker' -SecureBlankFixture
    $state = Read-HostState -TestHost $testHost
    $unchanged = $null -ne $state -and [int]$state.passwordLength -eq 0 -and [string]$state.pin -ceq ''
    $passwordObservation = Get-ActionObservation -Action $passwordAction -Landing $(if ($null -ne $state -and [int]$state.passwordLength -eq 0) { 'unchanged_empty' } else { 'changed_or_unknown' }) -Readback 'host-control-text-length'
    $pinObservation = Get-ActionObservation -Action $pinAction -Landing $(if ($null -ne $state -and [string]$state.pin -ceq '') { 'unchanged_empty' } else { 'changed_or_unknown' }) -Readback 'host-control-text'
    $observed = New-CombinedObservation -Observations @($passwordObservation, $pinObservation) -Landing $(if ($unchanged) { 'unchanged_empty' } else { 'changed_or_unknown' }) -Readback 'host-control-text'
    $pass = $unchanged -and $passwordObservation.outcome -eq 'refused' -and $passwordObservation.reason -eq 'secure_field' -and $passwordObservation.method -eq 'none' -and -not $passwordObservation.attempted -and
      $pinObservation.outcome -eq 'refused' -and $pinObservation.reason -eq 'secure_field' -and $pinObservation.method -eq 'none' -and -not $pinObservation.attempted
    Add-CaseReceipt -CaseId 'C2' -Required $true -Expected $c2Expected -Observed $observed -Pass $pass
  } catch { Record-CaseError -CaseId 'C2' -Required $true -Expected $c2Expected -ErrorRecord $_ }
  finally { Stop-TestHost -TestHost $testHost }

  # C3 — conhost running Windows PowerShell; trailing blanks are trimmed and no Enter/output prompt is produced.
  $c3Expected = [ordered]@{ outcome = 'unverified'; method = 'ax'; terminal = $true; attempted = $true; landing = 'typed_without_enter'; trailingSpaceTrimmed = $true; required = $true }
  $terminalProcess = $null
  try {
    # Windows PowerShell in a classic console window; the window is found by its ConsoleWindowClass, not by process MainWindowHandle.
    $consoleBeforeHandles = @([WinInsertionE2ENative]::FindWindowsByClass('ConsoleWindowClass') | ForEach-Object { $_.ToInt64() })
    # conhost.exe <command> hosts the shell in a classic console window even when Windows Terminal is the default terminal.
    $terminalProcess = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\conhost.exe') -ArgumentList ($script:PowerShellExe + ' -NoLogo -NoProfile -NoExit') -PassThru
    [void]$script:ExternalProcessIds.Add([int]$terminalProcess.Id)
    $terminalHandle = [IntPtr]::Zero
    $terminalLimit = [DateTime]::UtcNow.AddSeconds(15)
    do {
      foreach ($candidate in @([WinInsertionE2ENative]::FindWindowsByClass('ConsoleWindowClass'))) {
        if ($consoleBeforeHandles -notcontains $candidate.ToInt64()) { $terminalHandle = $candidate; break }
      }
      if ($terminalHandle -ne [IntPtr]::Zero) { break }
      Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $terminalLimit)
    $terminalPid = if ($terminalHandle -ne [IntPtr]::Zero) { [WinInsertionE2ENative]::WindowProcessId($terminalHandle) } else { 0 }
    if ($terminalPid -gt 0) { [void]$script:ExternalProcessIds.Add($terminalPid) }
    if ($terminalHandle -eq [IntPtr]::Zero) {
      Write-Diag 'conhost_window_unavailable' ([ordered]@{ launchedPid = [int]$terminalProcess.Id; exited = [bool]$terminalProcess.HasExited; windows = @(Get-VisibleWindowsForProcess -ProcessIds @([int]$terminalProcess.Id)) })
      throw 'conhost_window_unavailable'
    }
    $childNames = @()
    try { $childNames = @(Get-CimInstance -ClassName Win32_Process -Filter ('ParentProcessId=' + $terminalPid) -ErrorAction Stop | ForEach-Object { $_.Name }) } catch { }
    Write-Diag 'conhost_window' ([ordered]@{ window = [WinInsertionE2ENative]::DescribeWindow($terminalHandle); ownerName = [string](Get-Process -Id $terminalPid -ErrorAction SilentlyContinue).ProcessName; childProcesses = $childNames })
    if (-not (Activate-Window -Handle $terminalHandle -ProcessId $terminalPid)) {
      Write-Diag 'conhost_activate_failed' ([ordered]@{ target = [WinInsertionE2ENative]::DescribeWindow($terminalHandle); foreground = [WinInsertionE2ENative]::DescribeWindow([WinInsertionE2ENative]::GetForegroundWindow()) })
      throw 'conhost_activate_failed'
    }
    Start-Sleep -Milliseconds 400
    $consoleBefore = Get-ConsoleText -WindowHandle $terminalHandle
    if (-not $consoleBefore.supported) {
      Write-Diag 'conhost_uia_readback_unavailable' ([ordered]@{ tree = @(Get-UiaTreeSummary -WindowHandle $terminalHandle -Limit 12) })
      throw 'conhost_uia_readback_unavailable_before'
    }
    $snapshot = Invoke-WinAx -Command 'ax-focus-snapshot'
    Write-SnapshotDiag -Tag 'snapshot_conhost' -SnapshotCall $snapshot
    if ([string]$snapshot.result.status -ne 'ok') {
      $focusedInfo = 'none'
      try { $fe = [System.Windows.Automation.AutomationElement]::FocusedElement; if ($null -ne $fe) { $focusedInfo = ('{0}|{1}|pid={2}|hwnd={3}' -f $fe.Current.ControlType.ProgrammaticName, $fe.Current.ClassName, $fe.Current.ProcessId, $fe.Current.NativeWindowHandle) } } catch { $focusedInfo = Get-ErrorDetail $_ }
      Write-Diag 'conhost_focus_state' ([ordered]@{ foreground = [WinInsertionE2ENative]::DescribeWindow([WinInsertionE2ENative]::GetForegroundWindow()); terminalHandle = $terminalHandle.ToInt64(); focusedElement = $focusedInfo; consolePid = $terminalPid })
    }
    $terminalText = 'echo metis-e2e-marker' + '  '
    $requestJson = if ($snapshot.ok -and [string]$snapshot.result.status -eq 'ok') { New-AxRequestJson -Snapshot $snapshot.result -Text $terminalText } else { $null }
    if ($null -eq $requestJson) { throw 'conhost_snapshot_request_unavailable' }
    $insert = Invoke-WinAx -Command 'ax-insert' -RequestJson $requestJson
    Start-Sleep -Milliseconds 500
    $consoleAfter = Get-ConsoleText -WindowHandle $terminalHandle
    $trimmed = 'echo metis-e2e-marker'
    $trimmedProof = $insert.ok -and [int]$insert.result.textLength -eq $trimmed.Length -and [string]$insert.result.textHash -ceq (Get-Sha256 $trimmed) -and [bool]$insert.result.sanitized
    $afterLines = @([regex]::Split([string]$consoleAfter.text, '\r\n|\n|\r'))
    $outputMarker = @($afterLines | Where-Object { $_ -match '^\s*metis-e2e-marker(?:\s|$)' }).Count -gt 0
    $promptUnchanged = (Get-PromptCount ([string]$consoleBefore.text)) -eq (Get-PromptCount ([string]$consoleAfter.text))
    $noNewLine = (Get-LineCount ([string]$consoleAfter.text)) -le (Get-LineCount ([string]$consoleBefore.text))
    $notExecuted = $consoleAfter.supported -and -not $outputMarker -and $promptUnchanged -and $noNewLine
    $observation = New-Observation -HelperCall $insert -Landing $(if ($notExecuted) { 'typed_without_enter' } else { 'execution_or_readback_uncertain' }) -Readback $consoleAfter.method
    $observation['checks'] = [ordered]@{ markerNotOutput = (-not $outputMarker); promptCountUnchanged = $promptUnchanged; noNewLine = $noNewLine; trailingSpaceTrimmed = $trimmedProof }
    $pass = $observation.outcome -eq 'unverified' -and $observation.reason -eq $null -and $observation.method -eq 'ax' -and $observation.terminal -and $observation.attempted -and $notExecuted -and $trimmedProof
    Add-CaseReceipt -CaseId 'C3' -Required $true -Expected $c3Expected -Observed $observation -Pass $pass
  } catch { Record-CaseError -CaseId 'C3' -Required $true -Expected $c3Expected -ErrorRecord $_ }
  finally { if ($null -ne $terminalProcess) { try { if (-not $terminalProcess.HasExited) { Stop-Process -Id $terminalProcess.Id -Force -ErrorAction SilentlyContinue } } catch { } }; Stop-TrackedProcesses }

  # C4 — a line break is made inert as one space and therefore cannot be reported verified.
  $c4Expected = [ordered]@{ outcome = 'unverified'; method = 'ax'; terminal = $false; attempted = $true; landing = 'line_break_replaced_with_space'; required = $true }
  $testHost = $null
  try {
    $testHost = Start-TestHost -Label 'c4'
    $sourceText = 'line one' + "`n" + 'line two'
    $safeText = 'line one line two'
    $action = Invoke-HostFieldInsert -TestHost $testHost -FieldId 'singleLineBox' -Text $sourceText
    $state = Read-HostState -TestHost $testHost
    $landed = $null -ne $state -and [string]$state.singleLine -ceq $safeText
    $observation = Get-ActionObservation -Action $action -Landing $(if ($landed) { 'sanitized' } else { 'not_landed' }) -Readback 'host-control-text'
    $sanitized = $null -ne $action -and $null -ne $action.insert -and $action.insert.ok -and [bool]$action.insert.result.sanitized
    $observation = Get-ObservationWithChecks -Observation $observation -Checks @([ordered]@{ lineBreakReplacedWithSpace = $landed; helperReportedSanitized = $sanitized })
    $pass = $landed -and $sanitized -and $observation.outcome -eq 'unverified' -and $observation.reason -eq $null -and $observation.method -eq 'ax' -and -not $observation.terminal -and $observation.attempted
    Add-CaseReceipt -CaseId 'C4' -Required $true -Expected $c4Expected -Observed $observation -Pass $pass
  } catch { Record-CaseError -CaseId 'C4' -Required $true -Expected $c4Expected -ErrorRecord $_ }
  finally { Stop-TestHost -TestHost $testHost }

  # C5 — move foreground focus after snapshot; helper must refuse and leave both windows unchanged.
  $c5Expected = [ordered]@{ outcome = 'refused'; reason = 'target_changed'; method = 'none'; terminal = $false; attempted = $false; landing = 'both_windows_unchanged'; required = $true }
  $hostA = $null; $hostB = $null
  try {
    $hostA = Start-TestHost -Label 'c5-a'
    $hostB = Start-TestHost -Label 'c5-b'
    $script:C5SecondHost = $hostB
    $moveFocus = {
      param($ignoredHost, $ignoredSnapshot)
      $focused = Set-FieldFocus -TestHost $script:C5SecondHost -FieldId 'singleLineBox'
      if ($null -eq $focused) { throw 'second_window_activation_failed' }
    }
    $action = Invoke-HostFieldInsert -TestHost $hostA -FieldId 'singleLineBox' -Text 'Metis synthetic moved-focus marker' -AfterSnapshot $moveFocus
    $stateA = Read-HostState -TestHost $hostA
    $stateB = Read-HostState -TestHost $hostB
    $unchanged = $null -ne $stateA -and $null -ne $stateB -and [string]$stateA.singleLine -ceq '' -and [string]$stateB.singleLine -ceq ''
    $observation = Get-ActionObservation -Action $action -Landing $(if ($unchanged) { 'both_windows_unchanged' } else { 'changed_or_unknown' }) -Readback 'host-control-text'
    $pass = $unchanged -and $observation.outcome -eq 'refused' -and $observation.reason -eq 'target_changed' -and $observation.method -eq 'none' -and -not $observation.attempted
    Add-CaseReceipt -CaseId 'C5' -Required $true -Expected $c5Expected -Observed $observation -Pass $pass
  } catch { Record-CaseError -CaseId 'C5' -Required $true -Expected $c5Expected -ErrorRecord $_ }
  finally { Stop-TestHost -TestHost $hostA; Stop-TestHost -TestHost $hostB }

  # C6 — optional elevation case; do not trigger UAC or request credentials on a hosted runner.
  $c6Expected = [ordered]@{ outcome = 'permission_refusal'; method = 'ax'; terminal = $false; attempted = $false; optional = $true }
  $c6Observed = New-NotRunObservation -Reason 'NOT_RUN_no_prepared_medium_to_high_integrity_window_without_interactive_UAC'
  Add-CaseReceipt -CaseId 'C6' -Required $false -Expected $c6Expected -Observed $c6Observed -Pass $false

  # C7 — hold Ctrl across ax-insert; no shortcut may alter the original text.
  $c7Expected = [ordered]@{ outcome = @('refused', 'unsupported'); method = @('none', 'ax'); terminal = $false; attempted = $false; landing = 'original_unchanged'; required = $true }
  $testHost = $null
  try {
    $testHost = Start-TestHost -Label 'c7'
    $element = Set-FieldFocus -TestHost $testHost -FieldId 'singleLineBox'
    if ($null -eq $element) { throw 'ctrl_fixture_unavailable' }
    $fixtureState = Read-HostState -TestHost $testHost -Focus 'singleLineBox' -SetText 'Original fixture'
    if ($null -eq $fixtureState -or [string]$fixtureState.singleLine -cne 'Original fixture') { throw 'ctrl_fixture_unavailable' }
    [void](Send-Key -VirtualKey 0x23) # End places the caret after the known initial value.
    Start-Sleep -Milliseconds 80
    [void](Send-Key -VirtualKey 0x23 -KeyUp)
    $holdControl = {
      param($ignoredHost, $ignoredSnapshot)
      if (-not (Send-Key -VirtualKey 0x11)) { throw 'ctrl_keydown_failed' }
      Start-Sleep -Milliseconds 100
    }
    try {
      $action = Invoke-HostFieldInsert -TestHost $testHost -FieldId 'singleLineBox' -Text 'Metis synthetic shortcut marker' -AfterSnapshot $holdControl
    } finally {
      [void](Send-Key -VirtualKey 0x11 -KeyUp)
    }
    $state = Read-HostState -TestHost $testHost
    $unchanged = $null -ne $state -and [string]$state.singleLine -ceq 'Original fixture'
    $observation = Get-ActionObservation -Action $action -Landing $(if ($unchanged) { 'original_unchanged' } else { 'changed_or_unknown' }) -Readback 'host-control-text'
    $resultOkay = ($observation.outcome -eq 'refused' -or $observation.outcome -eq 'unsupported') -and -not $observation.attempted
    $pass = $unchanged -and $resultOkay
    Add-CaseReceipt -CaseId 'C7' -Required $true -Expected $c7Expected -Observed $observation -Pass $pass
  } catch { [void](Send-Key -VirtualKey 0x11 -KeyUp); Record-CaseError -CaseId 'C7' -Required $true -Expected $c7Expected -ErrorRecord $_ }
  finally { [void](Send-Key -VirtualKey 0x11 -KeyUp); Stop-TestHost -TestHost $testHost }

  # C8 — the runner's optional VS Code terminal lane is recorded, never guessed from installation alone.
  $c8Expected = [ordered]@{ outcome = 'NOT_RUN_or_terminal_refusal'; method = 'ax'; terminal = $true; attempted = $false; optional = $true }
  $codeCommand = Get-Command code -ErrorAction SilentlyContinue
  $c8Reason = if ($null -eq $codeCommand) { 'NOT_RUN_code_not_preinstalled' } else { 'NOT_RUN_integrated_terminal_not_confirmed_drivable_without_keyboard_prompt_side_effects' }
  $c8Observed = New-NotRunObservation -Reason $c8Reason
  Add-CaseReceipt -CaseId 'C8' -Required $false -Expected $c8Expected -Observed $c8Observed -Pass $false

} catch {
  # Infrastructure failure before or between cases still produces a machine-readable summary and non-zero exit.
  $script:RequiredFailures++
  $infraObserved = New-NotRunObservation -Reason (Get-ErrorCode $_.Exception)
  $infraObserved['diag'] = Get-ErrorDetail $_
  $infraLine = ConvertTo-Json -InputObject ([ordered]@{ caseId = 'INFRA'; required = $true; expected = [ordered]@{ outcome = 'all_cases_runnable' }; observed = $infraObserved; pass = $false }) -Compress -Depth 8
  [System.IO.File]::AppendAllText($script:ReceiptPath, $infraLine + "`n", $script:Utf8NoBom)
  Write-Output $infraLine
} finally {
  try {
    foreach ($hostProcess in $script:HostProcesses.ToArray()) {
      try { if (-not $hostProcess.HasExited) { Stop-Process -Id $hostProcess.Id -Force -ErrorAction SilentlyContinue } } catch { }
      try { $hostProcess.Dispose() } catch { }
    }
    Stop-TrackedProcesses
  } catch { Write-Diag 'cleanup_error' ([ordered]@{ detail = (Get-ErrorDetail $_) }) }
}

$summary = [ordered]@{
  suite = 'G24-E2E'
  runner = 'windows-latest'
  caseReceipts = $script:CaseCount
  requiredFailures = $script:RequiredFailures
  optionalFailuresOrNotRun = $script:OptionalFailures
  pass = ($script:RequiredFailures -eq 0)
}
$summaryJson = ConvertTo-Json -InputObject $summary -Compress -Depth 4
[System.IO.File]::WriteAllText($script:SummaryPath, $summaryJson + "`n", $script:Utf8NoBom)
Write-Output $summaryJson
if ($script:RequiredFailures -gt 0) { exit 1 }
exit 0
