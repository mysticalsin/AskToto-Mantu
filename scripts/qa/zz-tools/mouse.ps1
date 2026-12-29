# The hand on the mouse. One order per line: "click x y" or "wheel x y steps" (down). It answers which window lies under
# the mouse at that moment, and which one is in front afterwards.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Hand {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint what, int x, int y, int data, IntPtr extra);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [StructLayout(LayoutKind.Sequential)] public struct Spot { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Spot spot);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr window, uint which);
  public static string Under(int x, int y) {
    var spot = new Spot();
    spot.X = x;
    spot.Y = y;
    return Name(GetAncestor(WindowFromPoint(spot), 2));
  }
  public static string Front() { return Name(GetForegroundWindow()); }
  static string Name(IntPtr window) {
    var text = new StringBuilder(200);
    uint process;
    GetWindowText(window, text, 200);
    GetWindowThreadProcessId(window, out process);
    return process + " " + text;
  }
}
'@
[void][Hand]::SetProcessDPIAware()
[Console]::Out.WriteLine('ready front ' + [Hand]::Front())
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $order = $line.Split(' ')
  $moved = [Hand]::SetCursorPos([int]$order[1], [int]$order[2])
  Start-Sleep -Milliseconds 80
  $under = [Hand]::Under([int]$order[1], [int]$order[2])
  if ($order[0] -eq 'click') {
    [Hand]::mouse_event(2, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 50; [Hand]::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)
  }
  if ($order[0] -eq 'wheel') {
    for ($i = 0; $i -lt [int]$order[3]; $i++) { [Hand]::mouse_event(0x800, 0, 0, -120, [IntPtr]::Zero); Start-Sleep -Milliseconds 40 }
  }
  Start-Sleep -Milliseconds 150
  [Console]::Out.WriteLine("$line moved=$moved under=[$under] front=[$([Hand]::Front())]")
}
