// Start the packaged app inside a Windows job object: a fixed processor affinity and a cap on committed memory for
// the whole tree. The launcher puts itself in the job first, so the app and every child are born inside it.
// https://learn.microsoft.com/windows/win32/api/winnt/ns-winnt-jobobject_basic_limit_information
import { execFileSync, spawn } from 'node:child_process'
import path from 'node:path'
import { listProcesses, ownedProcesses } from '../owned-processes.mjs'
import { powershellPath, quitApp, throwawayEnv, useNormalPriority } from '../lib/windows-host.mjs'

const AFFINITY_FLAG = '0x10' // JOB_OBJECT_LIMIT_AFFINITY
const JOB_MEMORY_FLAG = '0x200' // JOB_OBJECT_LIMIT_JOB_MEMORY

// Struct layouts follow winnt.h. Information class 9 is JobObjectExtendedLimitInformation.
const NATIVE = `using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class MetisWeakPc {
  [StructLayout(LayoutKind.Sequential)] struct Basic {
    public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize; public uint ActiveProcessLimit;
    public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass; }
  [StructLayout(LayoutKind.Sequential)] struct Io { public ulong A, B, C, D, E, F; }
  [StructLayout(LayoutKind.Sequential)] struct Extended {
    public Basic BasicLimitInformation; public Io IoInfo; public UIntPtr ProcessMemoryLimit;
    public UIntPtr JobMemoryLimit; public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed; }
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref Extended info, uint length);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool QueryInformationJobObject(IntPtr job, int infoClass, ref Extended info, uint length, IntPtr ret);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  public static IntPtr Apply(uint flags, ulong affinity, ulong memory) {
    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    if (job == IntPtr.Zero) throw new Win32Exception();
    Extended info = new Extended();
    info.BasicLimitInformation.LimitFlags = flags;
    info.BasicLimitInformation.Affinity = new UIntPtr(affinity);
    info.JobMemoryLimit = new UIntPtr(memory);
    if (!SetInformationJobObject(job, 9, ref info, (uint)Marshal.SizeOf(typeof(Extended)))) throw new Win32Exception();
    if (!AssignProcessToJobObject(job, GetCurrentProcess())) throw new Win32Exception();
    return job;
  }
  public static ulong Peak(IntPtr job) {
    Extended info = new Extended();
    if (!QueryInformationJobObject(job, 9, ref info, (uint)Marshal.SizeOf(typeof(Extended)), IntPtr.Zero))
      throw new Win32Exception();
    return info.PeakJobMemoryUsed.ToUInt64();
  }
}`

const quote = (value) => `'${String(value).replaceAll("'", "''")}'`

export function launcherScript(exe, args, { affinity, memoryBytes }) {
  const commandLine = args.map((arg) => `"${arg}"`).join(' ')
  return `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -IgnoreWarnings -TypeDefinition @'
${NATIVE}
'@
$job = [MetisWeakPc]::Apply((${AFFINITY_FLAG} -bor ${JOB_MEMORY_FLAG}), ${affinity}, ${memoryBytes})
$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = ${quote(exe)}
$start.Arguments = ${quote(commandLine)}
$start.UseShellExecute = $false
[Console]::Out.WriteLine('STARTED ' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
$app = [Diagnostics.Process]::Start($start)
[Console]::Out.WriteLine('PID ' + $app.Id)
[Console]::Out.Flush()
$app.WaitForExit()
[Console]::Out.WriteLine('PEAK ' + [MetisWeakPc]::Peak($job))
[Console]::Out.WriteLine('EXIT ' + $app.ExitCode)`
}

export function parseLauncher(output) {
  const read = (name) => {
    const match = new RegExp(`^${name} (-?\\d+)\\r?$`, 'm').exec(output)
    return match ? Number(match[1]) : null
  }
  return { pid: read('PID'), startedMs: read('STARTED'), peakBytes: read('PEAK'), exitCode: read('EXIT') }
}

/** Resolves once the app process exists. `seen()` gives what the launcher has said so far. */
export async function startInJob(exe, { profile, args = [], env = {}, limits, timeoutMs = 60_000 }) {
  const script = launcherScript(exe, args, limits)
  useNormalPriority()
  const launcher = spawn(
    powershellPath(),
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...throwawayEnv(profile), ...env } }
  )
  let output = ''
  let errors = ''
  let closed = false
  launcher.stderr.on('data', (data) => (errors = (errors + data).slice(-2000)))
  await new Promise((resolve, reject) => {
    const done = (error) => {
      clearTimeout(timer)
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(() => done(new Error(`the job object launcher said nothing: ${errors}`)), timeoutMs)
    launcher.stdout.on('data', (data) => {
      // The app inherits this pipe, so keep only what the parser can use.
      output = (output + data).replace(/^(?!(PID|STARTED|PEAK|EXIT) ).*\n/gm, '')
      if (parseLauncher(output).pid !== null) done()
    })
    launcher.once('error', (error) => {
      closed = true
      done(error)
    })
    launcher.once('exit', () => {
      closed = true
      done(parseLauncher(output).pid === null ? new Error(`the job object launcher failed: ${errors}`) : null)
    })
  })
  const { pid } = parseLauncher(output)
  const installRoot = path.dirname(exe)
  const exited = () => closed || parseLauncher(output).exitCode !== null
  const remaining = () =>
    ownedProcesses(listProcesses('win32', { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 }), {
      mainPid: null,
      installRoot,
      platform: 'win32'
    })
  const taskkill = (list) => {
    try {
      execFileSync('taskkill', list, { stdio: 'ignore' })
    } catch {
      // Already gone.
    }
  }
  return {
    pid,
    exited,
    seen: () => parseLauncher(output),
    /** @returns {Promise<'closed' | 'killed'>} */
    async stop() {
      const how = await quitApp({
        pid,
        exited,
        remaining,
        ask: () => taskkill(['/PID', String(pid)]),
        kill: (target) => taskkill(['/PID', String(target), '/T', '/F']),
        politeMs: 8_000,
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        now: () => Date.now()
      })
      // Give the launcher a moment to report the peak, then let it go.
      for (let i = 0; i < 20 && !closed; i++) await new Promise((resolve) => setTimeout(resolve, 250))
      launcher.kill()
      launcher.stdout.destroy()
      launcher.stderr.destroy()
      return how
    }
  }
}

/** The affinity of every process of the app, the device tier its windows were told, and the priority of its main
 *  process. No command line leaves. */
export function probeLimits(exe, mainPid) {
  const query = `[Console]::OutputEncoding = [Text.Encoding]::UTF8;
$rows = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq ${quote(exe)} } | ForEach-Object {
  $mask = 0; try { $mask = [long](Get-Process -Id $_.ProcessId).ProcessorAffinity } catch {}
  $tier = ''; if ($_.CommandLine -match '--metis-device-tier=([a-z-]+)') { $tier = $Matches[1] }
  [pscustomobject]@{ affinity = $mask; tier = $tier } });
@{ rows = $rows; priority = [string](Get-Process -Id ${mainPid}).PriorityClass } | ConvertTo-Json -Compress -Depth 3`
  const output = execFileSync(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', query], {
    encoding: 'utf8',
    timeout: 30_000
  })
  const { rows, priority } = JSON.parse(output.replace(/^\uFEFF/, ''))
  return {
    priority,
    affinity: rows.map((row) => row.affinity).filter((mask) => mask > 0),
    tiers: rows.map((row) => row.tier).filter(Boolean)
  }
}
