# metis-win-ax.ps1 (G24): Windows focus snapshot and compare-and-insert through UI Automation and SendInput.
#
# Launched by src/main/win-ax-helper.ts as the pinned System32 powershell.exe with -File and ONE argv word
# (ax-focus-snapshot | ax-insert | serve). `serve` is the long-lived form: it compiles once, then answers one request
# line at a time on stdin (`ax-focus-snapshot`, `ax-insert <json>` or `ping`) with the same ONE JSON line per request,
# and exits when stdin closes (Metis is gone). Every request runs through the same code and checks as the one-shot form. The dictated text and every other parameter of ax-insert arrive on STDIN as JSON,
# never on the command line (a command line is readable by any local process). Output is ONE JSON line on stdout with
# the same shape the macOS helper writes (see src/main/mac-ax-helper.ts). The text of a field is never output: only
# its SHA-256 and length. A password field is never read at all.
#
# ax-insert order: validate the request, re-resolve the focused element NOW, refuse a secure field first, compare
# pid / top-level window / runtime id / value hash / selection, refuse a target in a higher integrity level (UIPI would
# drop the input), wait for Ctrl/Alt/Win to be released, re-resolve and re-compare as the last step before the first
# key, then send UTF-16 code units as KEYEVENTF_UNICODE (no clipboard, never Enter), re-checking the foreground window
# between chunks, then read the value back. Anything that cannot be read back is reported "unverified".
#
# Safety bar (same as the reviewed macOS helper): the target is bound by process id + process start time (> 0) + the
# element's own top-level window handle + UI Automation runtime id; password fields (IsPassword or a password-like
# label) are refused first and never read; text the sink changed or typed into a terminal/unknown host is never
# "verified"; "attempted" is true as soon as the OS accepted any input, so a later refusal is never a "nothing
# happened" receipt; the clipboard is never used; a watchdog answers from a preset JSON line and exits before the
# caller's kill, so nothing hangs and nothing is typed after the answer.

param([Parameter(Position = 0)][string]$Command = '')

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
$script:SentAny = $false
$utf8 = New-Object System.Text.UTF8Encoding $false
$MaxValueChars = 1000000
$MaxTextChars = 8000
# Internal deadlines, below the TypeScript kill (win-ax-helper.ts) which also covers PowerShell start and Add-Type.
$SnapshotBudgetMs = 7000
$InsertBudgetMs = 14000
$script:WatchdogArmed = $false

function Emit($object) {
  # The watchdog may already have answered; one JSON line only.
  if ($script:WatchdogArmed -and -not [MetisWin]::ClaimOutput()) { Start-Sleep -Seconds 30; return }
  $json = ($object | ConvertTo-Json -Compress -Depth 6)
  $bytes = $utf8.GetBytes($json + "`n")
  $out = [Console]::OpenStandardOutput()
  $out.Write($bytes, 0, $bytes.Length)
  $out.Flush()
}

function Emit-Snapshot($status, $s) {
  $o = [ordered]@{
    status = $status; pid = $null; bundleId = $null; processStartMs = $null; windowId = $null; role = $null
    subrole = $null; token = $null; secure = $false; editable = $false; terminal = $false; valueHash = $null
    valueLength = $null; valueTooLarge = $false; selection = $null
  }
  if ($null -ne $s) { foreach ($k in @($o.Keys)) { if ($s.ContainsKey($k)) { $o[$k] = $s[$k] } } }
  Emit $o
}

function Emit-Insert($outcome, $reason, $method, $terminal, $sanitized, $textHash, $textLength) {
  Emit ([ordered]@{
      outcome = $outcome; reason = $reason; method = $method; terminal = [bool]$terminal; sanitized = [bool]$sanitized
      textHash = $textHash; textLength = [int]$textLength; clipboard = 'not_used'; attempted = [bool]$script:SentAny
    })
}

function Sha256Hex([string]$text) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash($utf8.GetBytes($text))) -replace '-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}

# The inert sink: control characters (C0, DEL, C1), line/paragraph separators and bidi controls never reach a field.
# Line breaks and tabs become a space, everything else in those ranges is dropped, an unpaired surrogate is dropped.
# Mirrors terminalSafe in native/mac-helper/main.swift and inertText in src/main/features/dictation/dictation-insert-win.ts.
function Get-InertText([string]$text, [bool]$trimTrailing) {
  $sb = New-Object System.Text.StringBuilder
  for ($i = 0; $i -lt $text.Length; $i++) {
    $c = [int]$text[$i]
    if ($c -eq 0x0A -or $c -eq 0x0D -or $c -eq 0x09 -or $c -eq 0x0B -or $c -eq 0x0C -or $c -eq 0x85 -or $c -eq 0x2028 -or $c -eq 0x2029) { [void]$sb.Append(' '); continue }
    if (($c -le 0x1F) -or ($c -ge 0x7F -and $c -le 0x9F) -or $c -eq 0x200E -or $c -eq 0x200F -or ($c -ge 0x202A -and $c -le 0x202E) -or ($c -ge 0x2066 -and $c -le 0x2069)) { continue }
    if ($c -ge 0xD800 -and $c -le 0xDBFF) {
      if (($i + 1) -lt $text.Length -and [int]$text[$i + 1] -ge 0xDC00 -and [int]$text[$i + 1] -le 0xDFFF) {
        [void]$sb.Append($text[$i]); [void]$sb.Append($text[$i + 1]); $i++
      }
      continue
    }
    if ($c -ge 0xDC00 -and $c -le 0xDFFF) { continue }
    [void]$sb.Append($text[$i])
  }
  $result = $sb.ToString()
  if ($trimTrailing) { $result = $result.TrimEnd(' ') }
  return $result
}

if ($Command -ne 'ax-focus-snapshot' -and $Command -ne 'ax-insert' -and $Command -ne 'serve') {
  Emit-Insert 'refused' 'invalid_request' 'none' $false $false $null 0
  exit 2
}
$isInsert = ($Command -eq 'ax-insert')
$serving = ($Command -eq 'serve')

function Fail-Unsupported() {
  if ($serving) { exit 2 }
  if ($isInsert) { Emit-Insert 'unsupported' 'unsupported' 'none' $false $false $null 0 } else { Emit-Snapshot 'no_focus' $null }
  exit 0
}

# Constrained Language Mode (AppLocker / WDAC) blocks Add-Type: nothing can be done safely, say so.
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { Fail-Unsupported }

try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.IO;
public static class MetisWin {
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int cls, IntPtr buf, int len, out int ret);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint n);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);

  public static IntPtr RootOf(IntPtr h) { return GetAncestor(h, 2); }
  // Watchdog: if the script has not answered by the deadline, write the preset JSON line (once) and exit 0. The line
  // is replaced by an "attempted, unverified" one just before input is sent. ClaimOutput() makes the answer exclusive.
  static int claimed = 0;
  static string timeoutJson = null;
  static System.Threading.Timer timer;
  public static bool ClaimOutput() { return System.Threading.Interlocked.Exchange(ref claimed, 1) == 0; }
  public static void SetTimeoutJson(string json) { timeoutJson = json; }
  public static void Disarm() { System.Threading.Timer t = timer; timer = null; if (t != null) t.Dispose(); }
  public static void Arm(int ms, string json) {
    Disarm();
    System.Threading.Interlocked.Exchange(ref claimed, 0);
    timeoutJson = json;
    timer = new System.Threading.Timer(delegate(object state) {
      if (System.Threading.Interlocked.Exchange(ref claimed, 1) != 0) return;
      try {
        byte[] b = new UTF8Encoding(false).GetBytes(timeoutJson + "\n");
        Stream o = Console.OpenStandardOutput(); o.Write(b, 0, b.Length); o.Flush();
      } catch { }
      Environment.Exit(0);
    }, null, ms, System.Threading.Timeout.Infinite);
  }
  public static string ClassName(IntPtr h) { StringBuilder sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }
  public static bool ModifiersDown() {
    // Ctrl, Alt (Menu), left/right Windows. Shift does not change a Unicode packet.
    int[] keys = new int[] { 0x11, 0x12, 0x5B, 0x5C };
    foreach (int k in keys) { if ((GetAsyncKeyState(k) & 0x8000) != 0) return true; }
    return false;
  }
  // The mandatory integrity RID of a process (0x1000 low, 0x2000 medium, 0x3000 high, 0x4000 system), or -1 when it
  // cannot be opened (which is what an elevated or protected process looks like to a medium-integrity caller).
  public static int IntegrityRid(uint pid) {
    IntPtr h = OpenProcess(0x1000, false, pid);
    if (h == IntPtr.Zero) return -1;
    try {
      IntPtr token;
      if (!OpenProcessToken(h, 0x8, out token)) return -1;
      try {
        int needed = 0;
        GetTokenInformation(token, 25, IntPtr.Zero, 0, out needed);
        if (needed <= 0) return -1;
        IntPtr buf = Marshal.AllocHGlobal(needed);
        try {
          int ret;
          if (!GetTokenInformation(token, 25, buf, needed, out ret)) return -1;
          IntPtr sid = Marshal.ReadIntPtr(buf);
          byte count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
          if (count == 0) return -1;
          return Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)));
        } finally { Marshal.FreeHGlobal(buf); }
      } finally { CloseHandle(token); }
    } finally { CloseHandle(h); }
  }
  // Sends the UTF-16 code units as KEYEVENTF_UNICODE down/up pairs. Returns how many INPUT records the OS accepted
  // (2 per unit); fewer than asked means the OS blocked some of it (UIPI, another thread's input hook).
  public static uint SendUnits(string units) {
    INPUT[] inputs = new INPUT[units.Length * 2];
    for (int i = 0; i < units.Length; i++) {
      for (int d = 0; d < 2; d++) {
        INPUT input = new INPUT();
        input.type = 1;
        input.U.ki.wVk = 0;
        input.U.ki.wScan = (ushort)units[i];
        input.U.ki.dwFlags = 0x0004 | (d == 1 ? 0x0002u : 0u);
        inputs[i * 2 + d] = input;
      }
    }
    return SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
  }
}
"@
} catch { Fail-Unsupported }

if (-not $serving) {
  [MetisWin]::Arm($(if ($isInsert) { $InsertBudgetMs } else { $SnapshotBudgetMs }), $(if ($isInsert) { '{"outcome":"refused","reason":"target_changed","method":"none","terminal":false,"sanitized":false,"textHash":null,"textLength":0,"clipboard":"not_used","attempted":false}' } else { '{"status":"no_focus","secure":false,"editable":false,"terminal":false,"valueTooLarge":false}' }))
  $script:WatchdogArmed = $true
}

$TerminalProcesses = @('windowsterminal', 'wt', 'openconsole', 'conhost', 'cmd', 'powershell', 'powershell_ise', 'pwsh', 'wsl', 'wslhost', 'bash', 'ssh', 'putty', 'kitty', 'mobaxterm', 'securecrt', 'hyper', 'termius', 'terminus', 'wezterm-gui', 'alacritty', 'mintty', 'conemu', 'conemu64', 'tabby', 'fluent-terminal')
$TerminalClasses = @('CASCADIA_HOSTING_WINDOW_CLASS', 'ConsoleWindowClass', 'PseudoConsoleWindow', 'mintty', 'VirtualConsoleClass', 'org.wezfurlong.wezterm')
$TerminalElementClasses = @('TermControl', 'TerminalControl')
# A console window is owned (GetWindowThreadProcessId) by the client process, while its UI Automation provider lives in the
# console host that serves it. These are the only window classes and provider images allowed to differ by pid.
$ConsoleHostImages = @{ 'ConsoleWindowClass' = @('conhost', 'openconsole'); 'CASCADIA_HOSTING_WINDOW_CLASS' = @('windowsterminal') }

# Terminal path = inert text, trailing blanks trimmed, no readback ("unverified"), never Return. Unknown hosts (no process
# name, no window class, or anything that throws while classifying) and embedded terminals (an element whose name,
# automation id or class says terminal/console/shell/xterm) take it too: it is the fail-closed choice.
function Test-Terminal($procName, $cls, $info) {
  try {
    if ([string]::IsNullOrEmpty($procName) -or [string]::IsNullOrEmpty($cls)) { return $true }
    if ($TerminalProcesses -contains $procName.ToLowerInvariant()) { return $true }
    if ($TerminalClasses -contains $cls) { return $true }
    if ($TerminalElementClasses -contains [string]$info.ClassName) { return $true }
    $label = ([string]$info.Name) + ' ' + ([string]$info.AutomationId) + ' ' + ([string]$info.ClassName)
    if ($label.Length -le 400 -and $label -match '(?i)terminal|console|\bshell\b|xterm|\bpty\b|konsole') { return $true }
    return $false
  } catch { return $true }
}

# The console-host pair: the focused element's process differs from the foreground window owner only when the window is a
# console host class, the element's image is that class's console host, both start times are known, and one process is
# the direct parent of the other (and started first). Anything else is not a pair (fail closed).
function Test-ConsoleHostPair($fg, [int]$ownerPid, [int]$elementPid) {
  try {
    $cls = [MetisWin]::ClassName($fg)
    if ([string]::IsNullOrEmpty($cls) -or -not $ConsoleHostImages.ContainsKey($cls)) { return $false }
    if ($ownerPid -le 0 -or $elementPid -le 0 -or $ownerPid -eq $elementPid) { return $false }
    $elementProc = [System.Diagnostics.Process]::GetProcessById($elementPid)
    $ownerProc = [System.Diagnostics.Process]::GetProcessById($ownerPid)
    if ($ConsoleHostImages[$cls] -notcontains $elementProc.ProcessName.ToLowerInvariant()) { return $false }
    $elementStart = [long]([DateTimeOffset]$elementProc.StartTime).ToUnixTimeMilliseconds()
    $ownerStart = [long]([DateTimeOffset]$ownerProc.StartTime).ToUnixTimeMilliseconds()
    if ($elementStart -le 0 -or $ownerStart -le 0) { return $false }
    $parents = @{}
    foreach ($row in @(Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId=' + $elementPid + ' OR ProcessId=' + $ownerPid) -ErrorAction Stop)) {
      $parents[[int]$row.ProcessId] = [int]$row.ParentProcessId
    }
    if ($parents.ContainsKey($ownerPid) -and $parents[$ownerPid] -eq $elementPid) { return ($elementStart -le $ownerStart) }
    if ($parents.ContainsKey($elementPid) -and $parents[$elementPid] -eq $ownerPid) { return ($ownerStart -le $elementStart) }
    return $false
  } catch { return $false }
}

# The opaque element handle: the UI Automation runtime id (hashed when long). Never the text.
function Get-Token($element) {
  $runtime = $null
  try { $runtime = ($element.GetRuntimeId() -join '.') } catch { }
  if ([string]::IsNullOrEmpty($runtime)) { return $null }
  if ($runtime.Length -gt 150) { return 'h' + (Sha256Hex $runtime) }
  return $runtime
}

# The top-level window that owns the element itself: the first ancestor with a window handle, then its root. Zero when
# it cannot be determined (the caller fails closed).
function Get-RootHwnd($element) {
  try {
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $node = $element
    for ($depth = 0; $depth -lt 64 -and $null -ne $node; $depth++) {
      $handle = [int64]$node.Current.NativeWindowHandle
      if ($handle -ne 0) { return [MetisWin]::RootOf([IntPtr]$handle) }
      $node = $walker.GetParent($node)
    }
  } catch { }
  return [IntPtr]::Zero
}

function Get-Pattern($element, $pattern) {
  $obj = $null
  try { if ($element.TryGetCurrentPattern($pattern, [ref]$obj)) { return $obj } } catch { }
  return $null
}

# The field's text and selection through TextPattern (preferred: offsets are coherent) or ValuePattern. Never output.
function Read-Field($element) {
  $r = @{ text = $null; selection = $null; tooLarge = $false; readOnly = $false; hasValue = $false; hasText = $false }
  $tp = Get-Pattern $element ([System.Windows.Automation.TextPattern]::Pattern)
  $vp = Get-Pattern $element ([System.Windows.Automation.ValuePattern]::Pattern)
  if ($null -ne $vp) { $r.hasValue = $true; $r.readOnly = [bool]$vp.Current.IsReadOnly }
  try {
    if ($null -ne $tp) {
      $r.hasText = $true
      $text = $tp.DocumentRange.GetText($MaxValueChars + 1)
      if ($text.Length -gt $MaxValueChars) { $r.tooLarge = $true; return $r }
      $r.text = $text
      $sels = $tp.GetSelection()
      if ($sels.Length -eq 1) {
        $pre = $tp.DocumentRange.Clone()
        [void]$pre.MoveEndpointByRange([System.Windows.Automation.Text.TextPatternRangeEndpoint]::End, $sels[0], [System.Windows.Automation.Text.TextPatternRangeEndpoint]::Start)
        $loc = $pre.GetText($MaxValueChars + 1).Length
        $len = $sels[0].GetText($MaxValueChars + 1).Length
        if ($loc + $len -le $text.Length) { $r.selection = @{ location = [int]$loc; length = [int]$len } }
      }
    } elseif ($null -ne $vp) {
      $text = [string]$vp.Current.Value
      if ($text.Length -gt $MaxValueChars) { $r.tooLarge = $true; return $r }
      $r.text = $text
    }
  } catch { $r.text = $null; $r.selection = $null }
  return $r
}

# One look at the focused element. Returns @{ kind = ok | no_focus | permission; ...fields; text = internal only }.
function Resolve-Focus() {
  $fg = [MetisWin]::GetForegroundWindow()
  if ($fg -eq [IntPtr]::Zero) { return @{ kind = 'no_focus' } }
  [uint32]$fgPid = 0
  [void][MetisWin]::GetWindowThreadProcessId($fg, [ref]$fgPid)
  $own = [MetisWin]::IntegrityRid([uint32][System.Diagnostics.Process]::GetCurrentProcess().Id)
  $target = [MetisWin]::IntegrityRid($fgPid)
  if ($target -lt 0 -or ($own -ge 0 -and $target -gt $own)) { return @{ kind = 'permission'; pid = [int]$fgPid } }
  try { $element = [System.Windows.Automation.AutomationElement]::FocusedElement } catch { return @{ kind = 'no_focus' } }
  if ($null -eq $element) { return @{ kind = 'no_focus' } }
  $info = $element.Current
  $bindPid = [int]$fgPid
  $consolePair = $false
  if ([int]$info.ProcessId -ne $bindPid) {
    # Only a verified console-host pair may differ; the snapshot then binds to the element's own process.
    if (-not (Test-ConsoleHostPair $fg $bindPid ([int]$info.ProcessId))) { return @{ kind = 'no_focus' } }
    $consolePair = $true
    $bindPid = [int]$info.ProcessId
  }
  # The element must live in the foreground window itself, not merely in the same process.
  $root = Get-RootHwnd $element
  if ($root -eq [IntPtr]::Zero -or $root -ne $fg) { return @{ kind = 'no_focus' } }
  $pidValue = $bindPid
  $proc = $null; $procName = ''; $startMs = $null
  try {
    $proc = [System.Diagnostics.Process]::GetProcessById($pidValue)
    $procName = $proc.ProcessName
    $startMs = [long]([DateTimeOffset]$proc.StartTime).ToUnixTimeMilliseconds()
  } catch { }
  # A process whose start time is unknown cannot be told from a reused pid.
  if ($null -eq $startMs -or $startMs -le 0) { return @{ kind = 'no_focus' } }
  $safeName = ($procName -replace '[^A-Za-z0-9_.-]', '_')
  if ($safeName.Length -gt 100) { $safeName = $safeName.Substring(0, 100) }
  $token = Get-Token $element
  $cls = [MetisWin]::ClassName($fg)
  $terminal = (Test-Terminal $procName $cls $info) -or $consolePair
  $role = ([string]$info.ControlType.ProgrammaticName) -replace '^ControlType\.', ''
  $s = @{
    kind = 'ok'; pid = $pidValue
    bundleId = $(if ($safeName) { 'win:' + $safeName } else { $null })
    processStartMs = $startMs
    windowId = 'w' + $fg.ToInt64().ToString()
    role = $role; subrole = $null; token = $token
    secure = [bool]$info.IsPassword
    editable = $false; terminal = [bool]$terminal
    valueHash = $null; valueLength = $null; valueTooLarge = $false; selection = $null; text = $null
  }
  # A field that names itself a password is secure even when the app does not set IsPassword.
  if (-not $s.secure -and $role -eq 'Edit') {
    $label = ([string]$info.Name) + ' ' + ([string]$info.AutomationId)
    if ($label.Length -le 160 -and $label -match '(?i)pass(word|code|phrase)|\bpin\b|secret|\bcvv\b|security code|card number') { $s.secure = $true }
  }
  if ($s.secure) { return $s }   # a password field is never read
  $f = Read-Field $element
  $s.valueTooLarge = $f.tooLarge
  $s.selection = $f.selection
  if ($null -ne $f.text) {
    $s.text = $f.text
    $s.valueHash = Sha256Hex $f.text
    $s.valueLength = [int]$f.text.Length
  }
  $kindEditable = ($role -eq 'Edit' -or $role -eq 'Document' -or $role -eq 'ComboBox')
  if ($info.IsEnabled -and $info.IsKeyboardFocusable) {
    $s.editable = ($f.hasValue -and -not $f.readOnly) -or (-not $f.hasValue -and $f.hasText -and $kindEditable)
  }
  return $s
}

# Between chunks: same process, same foreground window, same focused element, still not a password field, no modifier
# held. Anything else stops the typing (what was already typed stays "attempted").
function Test-StillBound() {
  try {
    if ([MetisWin]::GetForegroundWindow() -ne $fgNow) { return $false }
    if ([MetisWin]::ModifiersDown()) { return $false }
    $el = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $el) { return $false }
    $i = $el.Current
    if ($i.IsPassword) { return $false }
    if ([int]$i.ProcessId -ne $reqPid) { return $false }
    return ((Get-Token $el) -eq [string]$req.token)
  } catch { return $false }
}

function Invoke-Ax($axCommand, $raw) {
$isInsert = ($axCommand -eq 'ax-insert')
$script:SentAny = $false
try {
  if (-not $isInsert) {
    $s = Resolve-Focus
    if ($s.kind -eq 'permission') { Emit-Snapshot 'permission' $null }
    elseif ($s.kind -ne 'ok') { Emit-Snapshot 'no_focus' $null }
    else { Emit-Snapshot 'ok' $s }
    return
  }

  # ---- ax-insert -------------------------------------------------------------------------------------------------
  if ($null -eq $raw) {
    $reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8, $false)
    $raw = $reader.ReadToEnd()
  }
  $req = $null
  if ($raw.Length -gt 262144) { Emit-Insert 'refused' 'invalid_request' 'none' $false $false $null 0; return }
  try { $req = $raw | ConvertFrom-Json } catch { }
  $valid = $false
  if ($null -ne $req) {
    $names = @($req.PSObject.Properties.Name)
    $valid = @(@('pid', 'processStartMs', 'windowId', 'token', 'valueHash', 'valueLength', 'selectionLocation', 'selectionLength', 'text') | Where-Object { $names -notcontains $_ }).Count -eq 0
  }
  if ($valid) {
    $valid = ($req.text -is [string]) -and ($req.windowId -is [string]) -and ($req.token -is [string]) -and ($req.valueHash -is [string]) `
      -and ($req.valueHash -match '^[0-9a-f]{64}$') -and ($req.token -match '^[A-Za-z0-9_.:@-]{1,160}$') -and ($req.windowId -match '^[A-Za-z0-9_.:@-]{1,160}$') `
      -and ($req.text.Length -ge 1) -and ($req.text.Length -le $MaxTextChars)
  }
  if ($valid) {
    try {
      $reqPid = [int]$req.pid; $reqStart = [long]$req.processStartMs; $reqLen = [int]$req.valueLength; $reqLoc = [int]$req.selectionLocation; $reqSelLen = [int]$req.selectionLength
      $valid = $reqPid -gt 0 -and $reqStart -gt 0 -and $reqLen -ge 0 -and $reqLoc -ge 0 -and $reqSelLen -ge 0 -and ($reqLoc + $reqSelLen) -le $reqLen
    } catch { $valid = $false }
  }
  if (-not $valid) { Emit-Insert 'refused' 'invalid_request' 'none' $false $false $null 0; return }

  function Compare-Target($s) {
    # Secure first, then identity, then content. Returns $null when the target is exactly what was bound.
    if ($s.kind -eq 'permission') { return 'permission' }
    if ($s.kind -ne 'ok') { return 'target_changed' }
    if ($s.secure) { return 'secure_field' }
    if ($s.pid -ne $reqPid -or $s.processStartMs -ne $reqStart -or $s.windowId -ne $req.windowId -or $s.token -ne $req.token) { return 'target_changed' }
    if ($s.valueTooLarge -or $null -eq $s.valueHash -or $null -eq $s.selection) { return 'unsupported' }
    if ($s.valueHash -ne $req.valueHash -or $s.valueLength -ne $reqLen -or $s.selection.location -ne $reqLoc -or $s.selection.length -ne $reqSelLen) { return 'target_changed' }
    if (-not $s.editable) { return 'unsupported' }
    return $null
  }

  $first = Resolve-Focus
  $refusal = Compare-Target $first
  if ($null -ne $refusal) {
    $outcome = $(if ($refusal -eq 'unsupported') { 'unsupported' } else { 'refused' })
    Emit-Insert $outcome $refusal 'none' ($first.ContainsKey('terminal') -and $first.terminal) $false $null 0
    return
  }
  $terminal = [bool]$first.terminal
  $text = Get-InertText ([string]$req.text) $terminal
  $sanitized = ($text -ne [string]$req.text)
  if ($text.Length -eq 0) { Emit-Insert 'refused' 'invalid_request' 'none' $terminal $sanitized $null 0; return }
  $textHash = Sha256Hex $text

  # Ctrl/Alt/Win still down (the dictation chord) would turn Unicode packets into shortcuts: wait briefly, then refuse.
  $deadline = [DateTime]::UtcNow.AddMilliseconds(1500)
  while ([MetisWin]::ModifiersDown() -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 25 }
  if ([MetisWin]::ModifiersDown()) { Emit-Insert 'refused' 'target_changed' 'none' $terminal $sanitized $null 0; return }

  # The last look before the first key: same checks again on a fresh resolve.
  $last = Resolve-Focus
  $refusal = Compare-Target $last
  if ($null -eq $refusal -and $last.terminal -ne $terminal) { $refusal = 'target_changed' }
  if ($null -ne $refusal) {
    $outcome = $(if ($refusal -eq 'unsupported') { 'unsupported' } else { 'refused' })
    Emit-Insert $outcome $refusal 'none' $terminal $sanitized $null 0
    return
  }
  $fgNow = [MetisWin]::GetForegroundWindow()
  if (('w' + $fgNow.ToInt64().ToString()) -ne $req.windowId) { Emit-Insert 'refused' 'target_changed' 'none' $terminal $sanitized $null 0; return }
  $expected = $first.text.Substring(0, $reqLoc) + $text + $first.text.Substring($reqLoc + $reqSelLen)

  # Chunks of at most 32 UTF-16 units, never splitting a surrogate pair; the foreground window is re-checked between them.
  $pos = 0; $complete = $true; $acceptedAny = $false; $stopped = $false
  while ($pos -lt $text.Length) {
    $take = [Math]::Min(32, $text.Length - $pos)
    if (($pos + $take) -lt $text.Length -and [char]::IsHighSurrogate($text[$pos + $take - 1])) { $take-- }
    if ($take -le 0) { $take = 1 }
    if (-not (Test-StillBound)) { $complete = $false; $stopped = $true; break }
    $chunk = $text.Substring($pos, $take)
    # From here a timeout means "may have been typed": the watchdog answers unverified, attempted.
    [MetisWin]::SetTimeoutJson('{"outcome":"unverified","reason":null,"method":"ax","terminal":false,"sanitized":false,"textHash":null,"textLength":0,"clipboard":"not_used","attempted":true}')
    $accepted = [MetisWin]::SendUnits($chunk)
    if ($accepted -gt 0) { $acceptedAny = $true; $script:SentAny = $true }
    if ($accepted -ne [uint32]($chunk.Length * 2)) { $complete = $false; break }
    $pos += $take
  }
  if (-not $acceptedAny) {
    # Nothing was typed: the target moved before the first key, or the OS (UIPI, an input hook) blocked it.
    if ($stopped) { Emit-Insert 'refused' 'target_changed' 'none' $terminal $sanitized $null 0; return }
    Emit-Insert 'refused' 'permission' 'none' $terminal $sanitized $null 0
    return
  }
  if (-not $complete) { Emit-Insert 'unverified' $null 'ax' $terminal $sanitized $textHash $text.Length; return }
  if ($terminal) { Emit-Insert 'unverified' $null 'ax' $true $sanitized $textHash $text.Length; return }
  # Text the sink changed is not the dictation: it is never verified, so it is never read back either.
  if ($sanitized) { Emit-Insert 'unverified' $null 'ax' $false $true $textHash $text.Length; return }

  # Read the value back (the app may need a moment to process the queued input).
  $verified = $false
  $until = [DateTime]::UtcNow.AddMilliseconds(600)
  do {
    Start-Sleep -Milliseconds 60
    $now = Resolve-Focus
    if ($now.kind -eq 'ok' -and -not $now.secure -and $now.pid -eq $reqPid -and $now.processStartMs -eq $reqStart -and $now.windowId -eq $req.windowId -and $now.token -eq $req.token -and $null -ne $now.text -and $now.valueHash -eq (Sha256Hex $expected)) { $verified = $true; break }
  } while ([DateTime]::UtcNow -lt $until)
  Emit-Insert $(if ($verified) { 'verified' } else { 'unverified' }) $null 'ax' $false $sanitized $textHash $text.Length
  return
} catch {
  if ($isInsert -and $script:SentAny) { Emit-Insert 'unverified' $null 'ax' $false $false $null 0 }
  elseif ($isInsert) { Emit-Insert 'unsupported' 'unsupported' 'none' $false $false $null 0 }
  else { Emit-Snapshot 'no_focus' $null }
  return
}
}

if ($serving) {
  $in = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8, $false)
  while ($true) {
    $line = $in.ReadLine()
    if ($null -eq $line) { break }
    $m = [regex]::Match($line, '^(ax-focus-snapshot|ax-insert|ping)(?: (.*))?$')
    if (-not $m.Success) { continue }
    $word = $m.Groups[1].Value
    if ($word -eq 'ping') { Emit ([ordered]@{ pong = $true }); continue }
    $isInsertNow = ($word -eq 'ax-insert')
    [MetisWin]::Arm($(if ($isInsertNow) { $InsertBudgetMs } else { $SnapshotBudgetMs }), $(if ($isInsertNow) { '{"outcome":"refused","reason":"target_changed","method":"none","terminal":false,"sanitized":false,"textHash":null,"textLength":0,"clipboard":"not_used","attempted":false}' } else { '{"status":"no_focus","secure":false,"editable":false,"terminal":false,"valueTooLarge":false}' }))
    $script:WatchdogArmed = $true
    Invoke-Ax $word ([string]$m.Groups[2].Value)
    [MetisWin]::Disarm()
    $script:WatchdogArmed = $false
  }
  exit 0
}
Invoke-Ax $Command $null
exit 0
