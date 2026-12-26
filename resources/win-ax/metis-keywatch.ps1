# metis-keywatch.ps1: the Windows twin of `metis-mac-helper watch-modifiers` (the global hold-chord helper).
#
# Launched by src/main/voice/chord-wiring.ts as the pinned System32 powershell.exe with -File, the poll interval in
# milliseconds and the pid of Metis as its two arguments. It polls which
# modifier keys are physically down (GetAsyncKeyState, 40 ms by default) and prints ONE line only when something
# changed:
#
#     m <modifierMask> <otherInputSeq>
#
# The mask bits are the ones in src/shared/voice/modifier-mask.ts (MODIFIER_BITS). `otherInputSeq` is a wrapping 32-bit
# counter that rises with every non-modifier key-down and mouse-button-down, so the recognizer knows "something else
# was pressed" without ever learning what: the protocol has no key code, so no key identity can leave this script.
#
# Why polling and not a keyboard hook or RegisterHotKey: polling needs no hook DLL, no message pump, no elevation and
# no permission prompt, it sees a lone modifier (RegisterHotKey cannot), and it cannot swallow or delay a key. It
# reads state only: it never installs a hook, never injects input, never writes a file and never touches the network.
#
# It exits the moment the launching Metis process is gone, and when its output pipe closes.

param(
  [Parameter(Position = 0)][string]$Interval = '40',
  [Parameter(Position = 1)][string]$ParentProcessId = '0'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

# Constrained Language Mode (AppLocker / WDAC) blocks Add-Type: there is nothing safe to do, so say so and stop.
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
  [Console]::Error.WriteLine('keywatch: constrained language mode')
  exit 2
}

# Two plain positional words, never flags: a word that starts with a dash is read by PowerShell as a parameter name.
$intervalMs = 40
$parsed = 0
if ([int]::TryParse($Interval, [ref]$parsed)) { $intervalMs = [Math]::Min(200, [Math]::Max(20, $parsed)) }
$parentPid = 0
$parsedPid = 0
if ([int]::TryParse($ParentProcessId, [ref]$parsedPid) -and $parsedPid -gt 0) { $parentPid = $parsedPid }

try {
  Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class MetisKeys {
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);

  // Bit values of the `m <mask> <seq>` protocol (MODIFIER_BITS in src/shared/voice/modifier-mask.ts).
  const int LeftControl = 1, RightControl = 2, LeftAlt = 4, RightAlt = 8, LeftWin = 16, RightWin = 32, LeftShift = 64, RightShift = 128;

  static bool Down(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }

  // AltGr is reported by Windows as Left Control + Right Alt, exactly as the protocol documents.
  static int Mask() {
    int m = 0;
    if (Down(0xA2)) m |= LeftControl;
    if (Down(0xA3)) m |= RightControl;
    if (Down(0xA4)) m |= LeftAlt;
    if (Down(0xA5)) m |= RightAlt;
    if (Down(0x5B)) m |= LeftWin;
    if (Down(0x5C)) m |= RightWin;
    if (Down(0xA0)) m |= LeftShift;
    if (Down(0xA1)) m |= RightShift;
    return m;
  }

  static bool IsModifierKey(int vk) {
    return vk == 0x10 || vk == 0x11 || vk == 0x12 || (vk >= 0xA0 && vk <= 0xA5) || vk == 0x5B || vk == 0x5C;
  }

  static bool[] was = new bool[256];

  // Rising edges of every key and mouse button that is not a modifier. The low bit ("pressed since the last call")
  // also catches a tap shorter than one interval; counting too much only ends a hold early, which is the safe side.
  static uint Seq(uint seq) {
    for (int vk = 1; vk < 255; vk++) {
      if (IsModifierKey(vk)) continue;
      short state = GetAsyncKeyState(vk);
      bool down = (state & 0x8000) != 0;
      if ((down && !was[vk]) || (!down && (state & 1) != 0)) unchecked { seq++; }
      was[vk] = down;
    }
    return seq;
  }

  static bool ParentGone(int parentPid) {
    if (parentPid <= 0) return false;
    try { Process.GetProcessById(parentPid); return false; } catch (ArgumentException) { return true; } catch (Exception) { return false; }
  }

  public static void Run(int intervalMs, int parentPid) {
    Stream output = Console.OpenStandardOutput();
    UTF8Encoding utf8 = new UTF8Encoding(false);
    int lastMask = -1;
    uint lastSeq = 0, seq = 0;
    bool first = true;
    int sinceParentCheck = 0;
    while (true) {
      int mask = Mask();
      seq = Seq(seq);
      if (first || mask != lastMask || seq != lastSeq) {
        first = false; lastMask = mask; lastSeq = seq;
        try {
          byte[] b = utf8.GetBytes("m " + mask + " " + seq + "\n");
          output.Write(b, 0, b.Length); output.Flush();
        } catch (Exception) { return; }
      }
      Thread.Sleep(intervalMs);
      sinceParentCheck += intervalMs;
      if (sinceParentCheck >= 1000) {
        sinceParentCheck = 0;
        if (ParentGone(parentPid)) return;
      }
    }
  }
}
"@
} catch {
  [Console]::Error.WriteLine('keywatch: could not start')
  exit 2
}

[MetisKeys]::Run($intervalMs, $parentPid)
exit 0
