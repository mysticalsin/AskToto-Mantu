/**
 * The real metis-win-helper.exe beside the real Windows PowerShell. Windows only: CI builds the program before the
 * tests run (scripts/build-win-helper.mjs), so a missing program is a failure here, never a skip.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { parseModifierLine } from '@shared/voice/modifier-mask'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => tmpdir() } }))
vi.mock('../../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, auditLog: vi.fn() }))

import { parseForegroundLine } from '../../foreground-watcher'
import { WINDOWS_POWERSHELL } from '../../win-security'
import { presenceProbeFor, WIN_ATTRIBUTES_SPAWN_SPEC } from '../storage/dataless'
import { parseLinks } from './descendant-tracker'
import { winHelperSpec, type WinHelperJob } from './win-helper'

function program(job: WinHelperJob, args: readonly string[] = []): { command: string; args: string[] } {
  const spec = winHelperSpec(job, args)
  if (!spec) throw new Error('metis-win-helper.exe is missing: run node scripts/build-win-helper.mjs')
  return spec
}

function run(spec: { command: string; args: string[] }, input = ''): string {
  return execFileSync(spec.command, spec.args, { input, encoding: 'utf8', timeout: 120_000, windowsHide: true })
}

/**
 * A real cloud placeholder needs the Cloud Files API: a registered sync root and, inside it, a file with a size and an
 * identity but no data and no provider. Declarations as in Microsoft's cfapi.h pages. C# 5: Windows PowerShell 5.1.
 */
const CLOUD_FILES_CSHARP = `
using System;
using System.Runtime.InteropServices;

public static class MetisCloudFile {
  [StructLayout(LayoutKind.Sequential)]
  struct CF_SYNC_REGISTRATION {
    public uint StructSize;
    [MarshalAs(UnmanagedType.LPWStr)] public string ProviderName;
    [MarshalAs(UnmanagedType.LPWStr)] public string ProviderVersion;
    public IntPtr SyncRootIdentity;
    public uint SyncRootIdentityLength;
    public IntPtr FileIdentity;
    public uint FileIdentityLength;
    public Guid ProviderId;
  }

  // Hydration and population are each a pair of USHORT (primary, modifier); the other three are 4-byte enums.
  [StructLayout(LayoutKind.Sequential)]
  struct CF_SYNC_POLICIES {
    public uint StructSize;
    public ushort HydrationPrimary;
    public ushort HydrationModifier;
    public ushort PopulationPrimary;
    public ushort PopulationModifier;
    public uint InSync;
    public uint HardLink;
    public uint PlaceholderManagement;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct FILE_BASIC_INFO {
    public long CreationTime;
    public long LastAccessTime;
    public long LastWriteTime;
    public long ChangeTime;
    public uint FileAttributes;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct CF_FS_METADATA {
    public FILE_BASIC_INFO BasicInfo;
    public long FileSize;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct CF_PLACEHOLDER_CREATE_INFO {
    [MarshalAs(UnmanagedType.LPWStr)] public string RelativeFileName;
    public CF_FS_METADATA FsMetadata;
    public IntPtr FileIdentity;
    public uint FileIdentityLength;
    public uint Flags;
    public int Result;
    public long CreateUsn;
  }

  [DllImport("cldapi.dll", CharSet = CharSet.Unicode)]
  static extern int CfRegisterSyncRoot(string SyncRootPath, ref CF_SYNC_REGISTRATION Registration,
    ref CF_SYNC_POLICIES Policies, uint RegisterFlags);

  [DllImport("cldapi.dll", CharSet = CharSet.Unicode)]
  static extern int CfCreatePlaceholders(string BaseDirectoryPath, ref CF_PLACEHOLDER_CREATE_INFO PlaceholderArray,
    uint PlaceholderCount, uint CreateFlags, out uint EntriesProcessed);

  [DllImport("cldapi.dll", CharSet = CharSet.Unicode)]
  static extern int CfUnregisterSyncRoot(string SyncRootPath);

  static void Check(string call, int hresult) {
    if (hresult < 0) throw new Exception(call + " failed with HRESULT 0x" + hresult.ToString("X8"));
  }

  public static void Create(string root) {
    CF_SYNC_REGISTRATION registration = new CF_SYNC_REGISTRATION();
    registration.StructSize = (uint)Marshal.SizeOf(typeof(CF_SYNC_REGISTRATION));
    registration.ProviderName = "MetisContractTest";
    registration.ProviderVersion = "1.0";
    registration.ProviderId = new Guid("6f1c2a4e-9b3d-4c57-8e21-5a7d0b9f3c64");

    CF_SYNC_POLICIES policies = new CF_SYNC_POLICIES();
    policies.StructSize = (uint)Marshal.SizeOf(typeof(CF_SYNC_POLICIES));
    // CF_HYDRATION_POLICY_FULL: ALWAYS_FULL refuses a placeholder without data.
    policies.HydrationPrimary = 2;
    // CF_POPULATION_POLICY_ALWAYS_FULL: a folder listing never waits for a provider, and there is none.
    policies.PopulationPrimary = 3;
    // The rest stays 0: no modifiers, CF_INSYNC_POLICY_NONE, CF_HARDLINK_POLICY_NONE and
    // CF_PLACEHOLDER_MANAGEMENT_POLICY_DEFAULT, which lets any process create while no provider is connected.

    // CF_REGISTER_FLAG_NONE
    Check("CfRegisterSyncRoot", CfRegisterSyncRoot(root, ref registration, ref policies, 0));

    CF_PLACEHOLDER_CREATE_INFO file = new CF_PLACEHOLDER_CREATE_INFO();
    file.RelativeFileName = "online-only.md";
    long now = DateTime.UtcNow.ToFileTimeUtc();
    file.FsMetadata.BasicInfo.CreationTime = now;
    file.FsMetadata.BasicInfo.LastAccessTime = now;
    file.FsMetadata.BasicInfo.LastWriteTime = now;
    file.FsMetadata.BasicInfo.ChangeTime = now;
    // FILE_ATTRIBUTE_NORMAL
    file.FsMetadata.BasicInfo.FileAttributes = 0x80;
    file.FsMetadata.FileSize = 4096;
    file.FileIdentity = Marshal.StringToHGlobalUni("online-only");
    file.FileIdentityLength = 22;
    // CF_PLACEHOLDER_CREATE_FLAG_MARK_IN_SYNC
    file.Flags = 2;
    try {
      uint processed;
      // CF_CREATE_FLAG_STOP_ON_ERROR
      int created = CfCreatePlaceholders(root, ref file, 1, 1, out processed);
      Check("CfCreatePlaceholders", created);
      Check("CfCreatePlaceholders (the file)", file.Result);
      if (processed != 1) throw new Exception("CfCreatePlaceholders processed " + processed + " files, not 1");
    } finally {
      Marshal.FreeHGlobal(file.FileIdentity);
    }
  }

  public static void Remove(string root) {
    Check("CfUnregisterSyncRoot", CfUnregisterSyncRoot(root));
  }
}
`

/** Makes the sync root with its online-only file in the folder `root`, or takes it away again. Throws with the name of
 *  the failed call and its HRESULT, so one run on GitHub says what to change. */
function cloudFiles(call: 'Create' | 'Remove', root: string): void {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    // CI exports PowerShell 7's module path; Windows PowerShell must load its own modules (Add-Type is in one).
    "$env:PSModulePath = $PSHOME + '\\Modules'",
    'try {',
    "Add-Type -IgnoreWarnings -TypeDefinition @'",
    CLOUD_FILES_CSHARP,
    "'@",
    `[MetisCloudFile]::${call}($env:METIS_SYNC_ROOT)`,
    // All errors, not the last: Add-Type reports each compiler error on its own. Written plainly, not as CLIXML.
    '} catch { $Error | ForEach-Object { [Console]::Error.WriteLine($_.ToString()) }; exit 1 }'
  ].join('\n')
  const result = spawnSync(
    WINDOWS_POWERSHELL,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { encoding: 'utf8', env: { ...process.env, METIS_SYNC_ROOT: root }, timeout: 120_000, windowsHide: true }
  )
  if (result.status !== 0) {
    throw new Error(`cloud files ${call}: ${result.error?.message ?? `exit ${result.status}`}\n${result.stderr}`)
  }
}

/** Starts a watcher for a stand-in parent, checks its first line, ends the parent and waits for the watcher. */
async function firstLineThenParentGone(
  job: WinHelperJob,
  argsFor: (parentPid: number) => string[],
  accepts: (line: string) => unknown
): Promise<void> {
  const parent = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  let watcher: ChildProcess | undefined
  try {
    const spec = program(job, argsFor(parent.pid as number))
    watcher = spawn(spec.command, spec.args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    const ended = new Promise<number | null>((resolve) => watcher?.once('exit', (code) => resolve(code)))
    let out = ''
    watcher.stdout?.setEncoding('utf8')
    watcher.stdout?.on('data', (chunk: string) => (out += chunk))
    await vi.waitFor(() => expect(out).toContain('\n'), { timeout: 30_000 })
    expect(accepts(out.slice(0, out.indexOf('\n')))).not.toBeNull()
    expect(watcher.exitCode).toBeNull()
    parent.kill()
    expect(await ended).toBe(0)
  } finally {
    parent.kill()
    watcher?.kill()
  }
}

describe.runIf(process.platform === 'win32')('metis-win-helper.exe (real program)', () => {
  it('is in the checkout', () => {
    expect(winHelperSpec('stat-attributes')).not.toBeNull()
  })

  it('stat-attributes answers the same words as PowerShell', () => {
    const dir = mkdtempSync(join(tmpdir(), 'win-helper-'))
    try {
      const plain = join(dir, 'plain.md')
      const offline = join(dir, 'offline.md')
      const unicode = join(dir, "Métis réunion d'équipe.md")
      const folder = join(dir, 'folder')
      for (const file of [plain, offline, unicode]) writeFileSync(file, 'fixture')
      mkdirSync(folder)
      execFileSync('attrib', ['+O', offline])
      const input = [plain, offline, unicode, folder, join(dir, 'gone.md'), '', plain].join('\0')

      const words = JSON.parse(run(program('stat-attributes'), input)) as Array<number | null>

      expect(words).toEqual(JSON.parse(run(WIN_ATTRIBUTES_SPAWN_SPEC, input)))
      expect(words).toHaveLength(7)
      expect((words[1] as number) & 0x1000).toBe(0x1000)
      expect((words[3] as number) & 0x10).toBe(0x10)
      expect(words.slice(4, 6)).toEqual([null, null])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 150_000)

  it('stat-attributes sees a real cloud-only file as PowerShell does', async () => {
    // .native: os.tmpdir() can be an 8.3 short path on a CI machine, and the sync root is named by its real one.
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'win-helper-cloud-')))
    const online = join(root, 'online-only.md')
    const plain = join(root, 'plain.md')
    let cleanupError: unknown
    try {
      cloudFiles('Create', root)
      writeFileSync(plain, 'fixture')
      const ask = (spec: { command: string; args: string[] }): number[] =>
        JSON.parse(run(spec, [online, plain].join('\0'))) as number[]

      const words = ask(program('stat-attributes'))

      // Windows hides a placeholder's marks from a program that did not ask to see them: PowerShell is the reference.
      expect(words).toEqual(ask(WIN_ATTRIBUTES_SPAWN_SPEC))
      // FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS or FILE_ATTRIBUTE_OFFLINE
      expect(words[0] & 0x401000).not.toBe(0)
      expect(words[1]).not.toBeNull()
      expect(words[1] & 0x401000).toBe(0)
      // The app's own question. Its PowerShell cannot start here, so only the program can have answered.
      const probe = presenceProbeFor('win32', {
        spawnSpec: { command: join(root, 'no-powershell.exe'), args: [] },
        timeoutMs: 120_000
      })
      expect(await probe([online, plain])).toEqual(['dataless', 'local'])
      // Asking downloaded nothing: the file is still online-only.
      expect(ask(WIN_ATTRIBUTES_SPAWN_SPEC)).toEqual(words)
    } finally {
      // Kept, not thrown: after a failed Create this fails too and would hide the first error.
      try {
        cloudFiles('Remove', root)
        rmSync(root, { recursive: true, force: true })
      } catch (error) {
        cleanupError = error
      }
    }
    expect(cleanupError).toBeUndefined()
  }, 600_000)

  it('process-links lists this process under its parent', () => {
    expect(parseLinks(run(program('process-links')))).toContainEqual({ pid: process.pid, ppid: process.ppid })
  })

  it('battery answers a percent or nothing', () => {
    expect(run(program('battery')).trim()).toMatch(/^(100|\d{1,2})?$/)
  })

  it('watch-frontmost prints a line the app accepts and ends after its parent', async () => {
    await firstLineThenParentGone('watch-frontmost', (pid) => [String(pid)], parseForegroundLine)
  }, 60_000)

  it('watch-modifiers prints a line the app accepts and ends after its parent', async () => {
    await firstLineThenParentGone('watch-modifiers', (pid) => ['40', String(pid)], parseModifierLine)
  }, 60_000)

  it('an unknown command ends with 2', () => {
    const { command } = program('battery')
    expect(spawnSync(command, ['no-such-command'], { timeout: 30_000, windowsHide: true }).status).toBe(2)
  })
})
