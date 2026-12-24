# metis-win-ax.ps1 (G24): Windows focus snapshot and compare-and-insert. Pinned powershell -File, one argv word
# (ax-focus-snapshot | ax-insert | serve). serve answers one stdin line and exits when stdin closes. Text arrives as
# JSON on stdin, never argv. One JSON line out; field text is never printed. Password fields are refused before any
# read. Terminals never paste and are never verified. Never-paste leaves the clipboard untouched. A guarded Ctrl+V
# runs only when paste is allowed and the target is not a terminal or secure. Slow hosts wait longer; a busy paste
# is not restored over. A non-terminal read-only TextPattern is not editable. Unreadable edits stay unverified.

param([Parameter(Position = 0)][string]$Command = '')

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
$script:SentAny = $false
$utf8 = New-Object System.Text.UTF8Encoding $false
$MaxValueChars = 1000000
$MaxTextChars = 8000
$OpaqueHash = '0000000000000000000000000000000000000000000000000000000000000000'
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
    valueLength = $null; valueTooLarge = $false; selection = $null; caretRect = $null
    beforeCaret = $null; afterCaret = $null; secureInputApp = $null; windowTitle = $null
  }
  if ($null -ne $s) { foreach ($k in @($o.Keys)) { if ($s.ContainsKey($k)) { $o[$k] = $s[$k] } } }
  Emit $o
}

function Emit-Insert(
  $outcome, $reason, $method, $terminal, $sanitized, $textHash, $textLength, $clipboard = 'not_used'
) {
  Emit ([ordered]@{
      outcome = $outcome; reason = $reason; method = $method; terminal = [bool]$terminal; sanitized = [bool]$sanitized
      textHash = $textHash; textLength = [int]$textLength; clipboard = $clipboard; attempted = [bool]$script:SentAny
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
  [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr h);
  [DllImport("user32.dll")] static extern bool CloseClipboard();
  [DllImport("user32.dll")] static extern bool EmptyClipboard();
  [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint fmt, IntPtr mem);
  [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint fmt);
  [DllImport("user32.dll")] static extern uint EnumClipboardFormats(uint fmt);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr mem);
  [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr mem);
  [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr mem);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr mem);
  static uint[] clipFmts;
  static byte[][] clipData;
  static bool OpenClip() {
    for (int i = 0; i < 8; i++) {
      if (OpenClipboard(IntPtr.Zero)) return true;
      System.Threading.Thread.Sleep(20);
    }
    return false;
  }
  static IntPtr CopyMem(byte[] data) {
    IntPtr mem = GlobalAlloc(0x0042, (UIntPtr)data.Length);
    if (mem == IntPtr.Zero) return IntPtr.Zero;
    IntPtr locked = GlobalLock(mem);
    if (locked == IntPtr.Zero) { GlobalFree(mem); return IntPtr.Zero; }
    Marshal.Copy(data, 0, locked, data.Length);
    GlobalUnlock(mem);
    return mem;
  }
  public static bool SaveClip() {
    clipFmts = null; clipData = null;
    if (!OpenClip()) return false;
    try {
      var fmts = new System.Collections.Generic.List<uint>();
      var datas = new System.Collections.Generic.List<byte[]>();
      uint fmt = 0; int n = 0; bool skip = false;
      while ((fmt = EnumClipboardFormats(fmt)) != 0) {
        n++;
        if (n > 24) { skip = true; break; }
        IntPtr h = GetClipboardData(fmt);
        ulong sz = h == IntPtr.Zero ? 0UL : GlobalSize(h).ToUInt64();
        IntPtr p = (h == IntPtr.Zero || sz == 0 || sz > 1048576) ? IntPtr.Zero : GlobalLock(h);
        if (p == IntPtr.Zero) { skip = true; break; }
        try {
          byte[] data = new byte[(int)sz];
          Marshal.Copy(p, data, 0, (int)sz);
          fmts.Add(fmt); datas.Add(data);
        } finally { GlobalUnlock(h); }
      }
      if (skip) return false;
      clipFmts = fmts.ToArray(); clipData = datas.ToArray();
      return true;
    } catch { clipFmts = null; clipData = null; return false; }
    finally { CloseClipboard(); }
  }
  public static bool WriteClipText(string text) {
    if (!OpenClip()) return false;
    try {
      if (!EmptyClipboard()) return false;
      byte[] bytes = Encoding.Unicode.GetBytes((text ?? "") + "\0");
      IntPtr mem = CopyMem(bytes);
      if (mem == IntPtr.Zero) return false;
      if (SetClipboardData(13, mem) == IntPtr.Zero) { GlobalFree(mem); return false; }
      return true;
    } finally { CloseClipboard(); }
  }
  public static void RestoreClip() {
    if (clipFmts == null || clipData == null) throw new System.InvalidOperationException("none");
    if (!OpenClip()) throw new System.InvalidOperationException("open");
    try {
      if (!EmptyClipboard()) throw new System.InvalidOperationException("empty");
      for (int i = 0; i < clipFmts.Length && i < clipData.Length; i++) {
        IntPtr mem = CopyMem(clipData[i]);
        if (mem == IntPtr.Zero || SetClipboardData(clipFmts[i], mem) == IntPtr.Zero) {
          if (mem != IntPtr.Zero) GlobalFree(mem);
          throw new System.InvalidOperationException("set");
        }
      }
    } finally { CloseClipboard(); }
  }
  // Ctrl then V, then key-up. Unicode typing keeps a zero virtual key. Enter is not a chord.
  public static uint SendCtrlV() {
    ushort ctrl = 0x11; ushort vkey = 0x56;
    ushort[] vks = new ushort[] { ctrl, vkey, vkey, ctrl };
    uint[] fl = new uint[] { 0u, 0u, 0x0002u, 0x0002u };
    INPUT[] inputs = new INPUT[4];
    for (int i = 0; i < 4; i++) {
      INPUT input = new INPUT();
      input.type = 1;
      input.U.ki.wScan = 0;
      input.U.ki.dwFlags = fl[i];
      input.U.ki.wVk=vks[i];
      inputs[i] = input;
    }
    return SendInput(4u, inputs, Marshal.SizeOf(typeof(INPUT)));
  }

  public static IntPtr RootOf(IntPtr h) { return GetAncestor(h, 2); }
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
    int[] keys = new int[] { 0x11, 0x12, 0x5B, 0x5C };
    foreach (int k in keys) { if ((GetAsyncKeyState(k) & 0x8000) != 0) return true; }
    return false;
  }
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
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO { public int cbSize; public int flags; public IntPtr hwndActive; public IntPtr hwndFocus; public IntPtr hwndCapture; public IntPtr hwndMenuOwner; public IntPtr hwndMoveSize; public IntPtr hwndCaret; public RECT rcCaret; }
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO lpgui);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);
  public static int[] CaretRect(uint threadId) {
    if (threadId == 0) return null;
    GUITHREADINFO info = new GUITHREADINFO();
    info.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
    if (!GetGUIThreadInfo(threadId, ref info)) return null;
    if (info.hwndCaret == IntPtr.Zero) return null;
    int w = info.rcCaret.Right - info.rcCaret.Left;
    int h = info.rcCaret.Bottom - info.rcCaret.Top;
    if (h <= 0 || w < 0) return null;
    POINT pt = new POINT { X = info.rcCaret.Left, Y = info.rcCaret.Top };
    if (!ClientToScreen(info.hwndCaret, ref pt)) return null;
    return new int[] { pt.X, pt.Y, w, h };
  }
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

# Terminal path = inert text, no readback, never paste. Unknown hosts and embedded terminals fail closed onto it.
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

# Console-host pair only: known class, matching provider image, known start times, and a direct parent. Else not a pair.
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

# Top-level window that owns the element. Zero when it cannot be determined (the caller fails closed).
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
function Read-Field($element, [uint32]$fgThreadId = 0) {
  $r = @{
    text = $null; selection = $null; caretRect = $null; beforeCaret = $null; afterCaret = $null
    tooLarge = $false; readOnly = $false; hasValue = $false; hasText = $false
    textOnly = $false; rangeReadOnly = $false
  }
  $tp = Get-Pattern $element ([System.Windows.Automation.TextPattern]::Pattern)
  $vp = Get-Pattern $element ([System.Windows.Automation.ValuePattern]::Pattern)
  if ($null -ne $vp) { $r.hasValue = $true; $r.readOnly = [bool]$vp.Current.IsReadOnly }
  try {
    if ($null -ne $tp) {
      $r.hasText = $true
      $r.textOnly = -not $r.hasValue
      try {
        $flag = $tp.DocumentRange.GetAttributeValue([System.Windows.Automation.Text.TextPattern]::IsReadOnlyAttribute)
        if ($flag -is [bool]) { $r.rangeReadOnly = [bool]$flag }
      } catch { }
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
        try {
          $rects = $sels[0].GetBoundingRectangles()
          if ($null -ne $rects -and $rects.Length -ge 4) {
            $rx = [double]$rects[0]; $ry = [double]$rects[1]; $rw = [double]$rects[2]; $rh = [double]$rects[3]
            if (-not [double]::IsNaN($rx) -and -not [double]::IsNaN($ry) -and $rw -ge 0 -and $rh -gt 0) {
              $r.caretRect = @{ x = $rx; y = $ry; width = $rw; height = $rh; unit = 'px' }
            }
          }
        } catch { }
      }
    } elseif ($null -ne $vp) {
      $text = [string]$vp.Current.Value
      if ($text.Length -gt $MaxValueChars) { $r.tooLarge = $true; return $r }
      $r.text = $text
    }
  } catch { $r.text = $null; $r.selection = $null }
  if ($null -ne $r.text -and $null -ne $r.selection) {
    try {
      $selLoc = [int]$r.selection.location
      $selLen = [int]$r.selection.length
      if ($selLoc -ge 0 -and $selLen -ge 0 -and ($selLoc + $selLen) -le $r.text.Length) {
        $bStart = [Math]::Max(0, $selLoc - 2)
        $bCount = $selLoc - $bStart
        $bSlice = $r.text.Substring($bStart, $bCount)
        if ($bSlice.Length -le 4) { $r.beforeCaret = $bSlice }
        $aStart = $selLoc + $selLen
        $aCount = [Math]::Min(2, $r.text.Length - $aStart)
        $aSlice = $r.text.Substring($aStart, $aCount)
        if ($aSlice.Length -le 4) { $r.afterCaret = $aSlice }
      }
    } catch { $r.beforeCaret = $null; $r.afterCaret = $null }
  }
  if ($null -eq $r.caretRect -and $fgThreadId -gt 0) {
    try {
      $guiCaret = [MetisWin]::CaretRect($fgThreadId)
      if ($null -ne $guiCaret -and $guiCaret.Length -eq 4) {
        $r.caretRect = @{ x = [double]$guiCaret[0]; y = [double]$guiCaret[1]; width = [double]$guiCaret[2]; height = [double]$guiCaret[3]; unit = 'px' }
      }
    } catch { }
  }
  if ($null -eq $r.caretRect) {
    try {
      $br = $element.Current.BoundingRectangle
      if (-not $br.IsEmpty -and $br.Width -gt 0 -and $br.Height -gt 0 -and -not [double]::IsInfinity($br.X) -and -not [double]::IsInfinity($br.Y)) {
        $r.caretRect = @{ x = [double]$br.X; y = [double]$br.Y; width = [double]$br.Width; height = [double]$br.Height; unit = 'px' }
      }
    } catch { }
  }
  return $r
}

function Test-UiaFlag($element, [string]$propertyName) {
  try {
    $prop = [System.Windows.Automation.AutomationElement]::$propertyName
    if ($null -eq $prop) { return $false }
    return [bool]$element.GetCurrentPropertyValue($prop)
  } catch { return $false }
}

function Test-AriaEditable($element) {
  try {
    $aria = [string]$element.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::AriaRoleProperty)
    return ($aria -eq 'textbox' -or $aria -eq 'searchbox' -or $aria -eq 'combobox')
  } catch { return $false }
}

# One look at the focused element. Returns @{ kind = ok | no_focus | permission; ...fields; text = internal only }.
function Resolve-Focus() {
  $fg = [MetisWin]::GetForegroundWindow()
  if ($fg -eq [IntPtr]::Zero) { return @{ kind = 'no_focus' } }
  [uint32]$fgPid = 0
  $fgThreadId = [MetisWin]::GetWindowThreadProcessId($fg, [ref]$fgPid)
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
    valueHash = $null; valueLength = $null; valueTooLarge = $false; selection = $null; caretRect = $null
    beforeCaret = $null; afterCaret = $null; secureInputApp = $null; text = $null; opaque = $false
    windowTitle = $null
    rangeReadOnly = $false
  }
  # A field that names itself a password is secure even when the app does not set IsPassword.
  if (-not $s.secure -and $role -eq 'Edit') {
    $label = ([string]$info.Name) + ' ' + ([string]$info.AutomationId)
    if ($label.Length -le 160 -and $label -match '(?i)pass(word|code|phrase)|\bpin\b|secret|\bcvv\b|security code|card number') { $s.secure = $true }
  }
  if ($s.secure) { return $s }   # a password field is never read
  # The window title chooses the writing style only; a title that cannot be read is left out.
  try {
    $title = [string][System.Windows.Automation.AutomationElement]::FromHandle($fg).Current.Name
    if ($title.Length -gt 300) { $title = $title.Substring(0, 300) }
    $s.windowTitle = $title
  } catch { }
  $f = Read-Field $element $fgThreadId
  $s.valueTooLarge = $f.tooLarge
  $s.selection = $f.selection
  $s.caretRect = $f.caretRect
  $s.beforeCaret = $f.beforeCaret
  $s.afterCaret = $f.afterCaret
  if ($null -ne $f.text) {
    $s.text = $f.text
    $s.valueHash = Sha256Hex $f.text
    $s.valueLength = [int]$f.text.Length
  }
  $s.rangeReadOnly = [bool]($f.textOnly -and $f.rangeReadOnly)
  $readOnly = [bool](($f.hasValue -and $f.readOnly) -or ($s.rangeReadOnly -and -not $s.terminal))
  $kindEditable = ($role -eq 'Edit' -or $role -eq 'Document' -or $role -eq 'ComboBox')
  $valueAvail = Test-UiaFlag $element 'IsValuePatternAvailableProperty'
  $textAvail = Test-UiaFlag $element 'IsTextPatternAvailableProperty'
  $textEditAvail = Test-UiaFlag $element 'IsTextEditPatternAvailableProperty'
  $ariaEditable = Test-AriaEditable $element
  $reach = $kindEditable -or $valueAvail -or $textAvail -or $textEditAvail -or $ariaEditable -or [bool]$f.hasText
  if ($info.IsEnabled -and $info.IsKeyboardFocusable -and -not $readOnly -and $reach) { $s.editable = $true }
  if ($s.editable -and -not $s.valueTooLarge -and $null -ne $s.text -and $null -eq $s.selection) {
    $s.selection = @{ location = [int]$s.valueLength; length = 0 }
    if ($null -eq $s.beforeCaret) {
      $bStart = [Math]::Max(0, $s.text.Length - 2)
      $s.beforeCaret = $s.text.Substring($bStart, $s.text.Length - $bStart)
      $s.afterCaret = ''
    }
  }
  if ($s.editable -and -not $s.valueTooLarge -and ($null -eq $s.valueHash -or $null -eq $s.selection)) {
    $s.opaque = $true
    $s.valueHash = $OpaqueHash
    $s.valueLength = 0
    $s.selection = @{ location = 0; length = 0 }
    $s.beforeCaret = $null
    $s.afterCaret = $null
    $s.text = $null
  }
  return $s
}

function Test-StillBound() {
  try {
    if ([MetisWin]::GetForegroundWindow() -ne $fgNow) { return $false }
    if ([MetisWin]::ModifiersDown()) { return $false }
    $el = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $el) { return $false }
    $i = $el.Current
    if ($i.IsPassword) { return $false }
    if ([int]$i.ProcessId -ne $reqPid) { return $false }
    $procNow = [System.Diagnostics.Process]::GetProcessById($reqPid)
    $started = [long]([DateTimeOffset]$procNow.StartTime).ToUnixTimeMilliseconds()
    if ($started -ne $reqStart) { return $false }
    return ((Get-Token $el) -eq [string]$req.token)
  } catch { return $false }
}

function Get-PasteSettleMs([string]$name) {
  $n = $name.ToLowerInvariant().Trim()
  if ($n.StartsWith('win:')) { $n = $n.Substring(4) }
  if ($n.EndsWith('.exe')) { $n = $n.Substring(0, $n.Length - 4) }
  $slow = @(
    'winword', 'excel', 'powerpnt', 'outlook', 'onenote', 'msaccess', 'mspub', 'visio', 'winproj', 'olk',
    'ms-teams', 'teams', 'msteams', 'chrome', 'msedge', 'msedgewebview2', 'brave', 'opera', 'vivaldi',
    'chromium', 'electron'
  )
  if ($slow -contains $n) { return 600 }
  return 120
}
function Test-PasteBusy() {
  try {
    $el = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $el) { return $false }
    $acc = Get-Pattern $el ([System.Windows.Automation.LegacyIAccessiblePattern]::Pattern)
    if ($null -ne $acc -and (([int]$acc.Current.State) -band 0x800) -ne 0) { return $true }
  } catch { }
  return $false
}
function Wait-PasteSettle([string]$bundleId) {
  $settleAt = [DateTime]::UtcNow.AddMilliseconds((Get-PasteSettleMs $bundleId))
  $capAt = $settleAt.AddMilliseconds(1500)
  $busy = $false
  do { Start-Sleep -Milliseconds 40; $busy = Test-PasteBusy } while (
    (([DateTime]::UtcNow -lt $settleAt) -or $busy) -and ([DateTime]::UtcNow -lt $capAt))
  return $busy
}
function Get-ClipDisposition([uint32]$seqAfterWrite, [bool]$hold) {
  if ([MetisWin]::GetClipboardSequenceNumber() -ne $seqAfterWrite) { return 'kept_newer' }
  if ($hold) { return 'left_unrestored' }
  try { [MetisWin]::RestoreClip(); return 'restored' } catch { return 'left_unrestored' }
}

function Invoke-GuardedPaste([string]$text, [bool]$sanitized, [string]$textHash, [bool]$canRead, [string]$expected) {
  if ($first.ContainsKey('rangeReadOnly') -and $first.rangeReadOnly) {
    Emit-Insert 'unsupported' 'unsupported' 'none' $false $false $null 0; return $true
  }
  # Terminals, secure fields, and "never paste" never reach the clipboard.
  if ((-not $terminal) -and (-not $first.secure) -and $allowPaste) {
    $deadline = [DateTime]::UtcNow.AddMilliseconds(1500)
    while ([MetisWin]::ModifiersDown() -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 25 }
    if ([MetisWin]::ModifiersDown()) {
      Emit-Insert 'refused' 'target_changed' 'none' $false $sanitized $null 0
      return $true
    }
    if (-not (Test-StillBound)) {
      Emit-Insert 'refused' 'target_changed' 'none' $false $sanitized $null 0
      return $true
    }
    $watch = '{"outcome":"unverified","reason":null,"method":"paste","terminal":false,'
    $watch += '"sanitized":false,"textHash":null,"textLength":0,"clipboard":"left_unrestored","attempted":true}'
    [MetisWin]::SetTimeoutJson($watch)
    $seqSeen = [MetisWin]::GetClipboardSequenceNumber()
    $saved = $false
    try { $saved = [MetisWin]::SaveClip() } catch { $saved = $false }
    if (-not $saved -or [MetisWin]::GetClipboardSequenceNumber() -ne $seqSeen) { return $false }
    if (-not (Test-StillBound)) {
      Emit-Insert 'refused' 'target_changed' 'none' $false $sanitized $null 0
      return $true
    }
    $wrote = $false
    try { $wrote = [MetisWin]::WriteClipText($text) } catch { $wrote = $false }
    $seqAfterWrite = [MetisWin]::GetClipboardSequenceNumber()
    if (-not $wrote) {
      $clip = Get-ClipDisposition $seqAfterWrite $false
      Emit-Insert 'unsupported' 'unsupported' 'none' $false $sanitized $null 0 $clip
      return $true
    }
    if (-not (Test-StillBound)) {
      $clip = Get-ClipDisposition $seqAfterWrite $false
      Emit-Insert 'refused' 'target_changed' 'none' $false $sanitized $null 0 $clip
      return $true
    }
    if ([MetisWin]::GetClipboardSequenceNumber() -ne $seqAfterWrite) {
      Emit-Insert 'refused' 'target_changed' 'none' $false $sanitized $null 0 'kept_newer'
      return $true
    }
    $accepted = [MetisWin]::SendCtrlV()
    if ($accepted -gt 0) { $script:SentAny = $true }
    $busy = Wait-PasteSettle ([string]$first.bundleId)
    $clip = Get-ClipDisposition $seqAfterWrite $busy
    if (-not $script:SentAny) {
      Emit-Insert 'refused' 'permission' 'none' $false $sanitized $null 0 $clip
      return $true
    }
    $proved = $false
    if ($canRead -and $expected.Length -gt 0) {
      $until = [DateTime]::UtcNow.AddMilliseconds(600)
      do {
        Start-Sleep -Milliseconds 60
        $now = Resolve-Focus
        $same = $now.kind -eq 'ok' -and -not $now.opaque -and -not $now.secure
        $same = $same -and $now.pid -eq $reqPid -and $now.processStartMs -eq $reqStart
        $same = $same -and $now.windowId -eq $req.windowId -and $now.token -eq $req.token
        if ($same -and $null -ne $now.text -and $now.valueHash -eq (Sha256Hex $expected)) { $proved = $true; break }
      } while ([DateTime]::UtcNow -lt $until)
    }
    $outcome = $(if ($proved) { 'verified' } else { 'unverified' })
    Emit-Insert $outcome $null 'paste' $false $sanitized $textHash $text.Length $clip
    return $true
  }
  Emit-Insert 'unsupported' 'unsupported' 'none' ([bool]$terminal) $false $null 0
  return $true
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
  $allowPaste = $false
  $preferPaste = $false
  $allowProp = $req.PSObject.Properties['allowPaste']
  if ($null -ne $allowProp -and $allowProp.Value -is [bool]) { $allowPaste = [bool]$allowProp.Value }
  $preferProp = $req.PSObject.Properties['preferPaste']
  if ($allowPaste -and $null -ne $preferProp -and $preferProp.Value -is [bool]) {
    $preferPaste = [bool]$preferProp.Value
  }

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
  $expected = $null
  if (-not $first.opaque) {
    if ($null -eq $first.text) { Emit-Insert 'refused' 'target_changed' 'none' $terminal $sanitized $null 0; return }
    try {
      $head = $first.text.Substring(0, $reqLoc)
      $tail = $first.text.Substring($reqLoc + $reqSelLen)
      $expected = $head + $text + $tail
    } catch { Emit-Insert 'refused' 'target_changed' 'none' $terminal $sanitized $null 0; return }
  }
  if ($first.rangeReadOnly -and -not $terminal) {
    Emit-Insert 'unsupported' 'unsupported' 'none' $false $false $null 0
    return
  }
  $mayPaste = ((-not $terminal) -and (-not $first.secure) -and $allowPaste)
  if ($mayPaste -and ($preferPaste -or $first.opaque)) {
    $canRead = ((-not $first.opaque) -and (-not $sanitized) -and ($null -ne $expected))
    $pasted = Invoke-GuardedPaste $text $sanitized $textHash $canRead ([string]$expected)
    if ($pasted) { return }
  }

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
    if ($mayPaste) {
      $canRead = ((-not $first.opaque) -and (-not $sanitized) -and ($null -ne $expected))
      $pasted = Invoke-GuardedPaste $text $sanitized $textHash $canRead ([string]$expected)
      if ($pasted) { return }
    }
    Emit-Insert 'refused' 'permission' 'none' $terminal $sanitized $null 0
    return
  }
  if (-not $complete) { Emit-Insert 'unverified' $null 'ax' $terminal $sanitized $textHash $text.Length; return }
  if ($terminal) { Emit-Insert 'unverified' $null 'ax' $true $sanitized $textHash $text.Length; return }
  # Text the sink changed is not the dictation: it is never verified, so it is never read back either.
  if ($sanitized) { Emit-Insert 'unverified' $null 'ax' $false $true $textHash $text.Length; return }
  if ($first.opaque -or $null -eq $expected) {
    Emit-Insert 'unverified' $null 'ax' $false $sanitized $textHash $text.Length
    return
  }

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
