$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class Snap {
  [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int cls, IntPtr buf, int len, out int ret);
  class Last { public long Cpu; public uint Hard; public ulong Io; }
  public static void Run(int everyMs) {
    int cpus = Environment.ProcessorCount; int cpuSize = cpus * 48; IntPtr cpuBuf = Marshal.AllocHGlobal(cpuSize); long[] cpuWas = new long[cpus * 5];
    Dictionary<long, long> threadWas = new Dictionary<long, long>();
    try {
      System.Diagnostics.Process me = System.Diagnostics.Process.GetCurrentProcess();
      me.ProcessorAffinity = new IntPtr(12); me.PriorityClass = System.Diagnostics.ProcessPriorityClass.High;
    } catch (Exception e) { Console.Error.WriteLine("recorder: " + e.Message); }
    int size = 8 << 20; IntPtr buf = Marshal.AllocHGlobal(size);
    Dictionary<long, Last> last = new Dictionary<long, Last>(); DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
    while (true) {
      int need; int rc = NtQuerySystemInformation(5, buf, size, out need);
      long at = (long)(DateTime.UtcNow - epoch).TotalMilliseconds;
      StringBuilder line = new StringBuilder(); line.Append(at);
      if (rc != 0) line.Append("|rc ").Append(rc.ToString("x"));
      int got; int rcCpu = NtQuerySystemInformation(8, cpuBuf, cpuSize, out got);
      line.Append(rcCpu == 0 ? "|cpu" : "|cpu rc " + rcCpu.ToString("x"));
      for (int c = 0; rcCpu == 0 && c < cpus; c++) {
        line.Append(c == 0 ? ":" : ";");
        for (int k = 0; k < 5; k++) {
          long v = Marshal.ReadInt64(cpuBuf, c * 48 + k * 8);
          line.Append(k == 0 ? "" : ",").Append((v - cpuWas[c * 5 + k]) / 10000); cpuWas[c * 5 + k] = v;
        }
      }
      long off = 0;
      while (rc == 0) {
        IntPtr p = new IntPtr(buf.ToInt64() + off);
        long next = (uint)Marshal.ReadInt32(p, 0); int threads = Marshal.ReadInt32(p, 4); long pid = Marshal.ReadInt64(p, 0x50);
        long cpu = Marshal.ReadInt64(p, 0x28) + Marshal.ReadInt64(p, 0x30); uint hard = (uint)Marshal.ReadInt32(p, 0x10);
        ulong io = (ulong)Marshal.ReadInt64(p, 0xE8) + (ulong)Marshal.ReadInt64(p, 0xF0);
        string name = pid == 0 ? "Idle" : Marshal.PtrToStringUni(Marshal.ReadIntPtr(p, 0x40), ((ushort)Marshal.ReadInt16(p, 0x38)) / 2);
        Last was; if (!last.TryGetValue(pid, out was) || cpu < was.Cpu) { was = new Last(); was.Cpu = cpu; was.Hard = hard; was.Io = io; }
        long ms = (cpu - was.Cpu) / 10000; bool app = name == "Metis.exe" || name == "node.exe" || name.StartsWith("metis-");
        if (app || ms >= 15) {
          line.Append('|').Append(name).Append(':').Append(pid).Append(':').Append(ms);
          if (app) {
            int ready = 0, running = 0, held = 0, paging = 0; string main = ""; StringBuilder busy = new StringBuilder();
            for (int i = 0; i < threads; i++) {
              IntPtr t = new IntPtr(p.ToInt64() + 0x100 + i * 0x50);
              int state = Marshal.ReadInt32(t, 0x44), why = Marshal.ReadInt32(t, 0x48);
              long tid = Marshal.ReadInt64(t, 0x30), tcpu = Marshal.ReadInt64(t, 0) + Marshal.ReadInt64(t, 8), twas;
              if (!threadWas.TryGetValue(tid, out twas) || tcpu < twas) twas = tcpu;
              threadWas[tid] = tcpu; long tms = (tcpu - twas) / 10000;
              if (tms >= 10 || state == 1 || state == 7) busy.Append(' ').Append(tid).Append('.').Append(Marshal.ReadInt32(t, 0x38)).Append('.').Append(tms).Append('.').Append(state);
              if (i == 0) main = state + "/" + why + "/" + Marshal.ReadInt32(t, 0x38);
              if (state == 1 || state == 7) ready++; else if (state == 2 || state == 3) running++;
              else if (why == 5 || why == 12) held++; else if (why == 1 || why == 2 || why == 8 || why == 9 || why == 18) paging++;
            }
            line.Append(':').Append(main).Append(":t").Append(threads).Append(":r").Append(ready).Append('+').Append(running).Append(":s").Append(held).Append(":p").Append(paging).Append(":h").Append(hard - was.Hard).Append(":io").Append((io - was.Io) / 1024);
            line.Append(":b").Append(Marshal.ReadInt32(p, 0x48)).Append(":w").Append(busy.ToString());
          } else {
            line.Append(":b").Append(Marshal.ReadInt32(p, 0x48));
          }
        }
        Last now = new Last(); now.Cpu = cpu; now.Hard = hard; now.Io = io; last[pid] = now;
        if (next == 0) break; off += next;
      }
      Console.Out.WriteLine(line.ToString()); Console.Out.Flush(); Thread.Sleep(everyMs);
    }
  }
}
'@
[Snap]::Run(100)
