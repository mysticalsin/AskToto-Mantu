import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { meetingUiDarwinGranted, type OsPermissionProbes } from '../grants'
import { execFileNoShellOutput } from '../../infra/process/exec-file'
import { WINDOWS_POWERSHELL } from '../../win-security'
import type { MeetingApp, MeetingUiNode, MeetingUiSnapshot } from '@shared/speaker-attribution'
import { currentMeetingUiRuntime } from './meeting-ui-gate'

const STDOUT_CAP = 500_000
const READ_TIMEOUT_MS = 2_500

export interface ScriptLocator {
  platform: string
  resourcesPath: string
  cwd: string
  /** The dev checkout path is included only when this is false. */
  packaged: boolean
}

export interface MeetingUiReadEnv {
  platform?: string
  resourcesPath?: string
  cwd?: string
  packaged?: boolean
  now?: () => number
  osProbe?: OsPermissionProbes
}

/**
 * Candidate script paths. Packaged apps use the resources folder only.
 * A dev checkout may also use resources/speaker-names under cwd. No filesystem calls.
 */
export function meetingUiScriptCandidates(locator: ScriptLocator): string[] {
  const name = locator.platform === 'darwin' ? 'meeting-ui.js' : locator.platform === 'win32' ? 'meeting-ui.ps1' : null
  if (!name) return []
  const out: string[] = []
  if (locator.resourcesPath.trim()) out.push(join(locator.resourcesPath, 'speaker-names', name))
  if (!locator.packaged && locator.cwd.trim()) out.push(join(locator.cwd, 'resources', 'speaker-names', name))
  return out
}

export function meetingUiSpawn(platform: string, script: string): { file: string; args: readonly string[] } | null {
  if (platform === 'darwin') return { file: '/usr/bin/osascript', args: ['-l', 'JavaScript', script] }
  if (platform === 'win32') {
    return {
      file: WINDOWS_POWERSHELL,
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script]
    }
  }
  return null
}

/** Parse helper stdout. Anything malformed, refused, or huge is "no window", and the text is not kept. */
export function snapshotFromHelperStdout(stdout: string, atMs: number): MeetingUiSnapshot | null {
  if (!stdout || stdout.length > STDOUT_CAP) return null
  let value: unknown
  try {
    value = JSON.parse(stdout)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (record.ok === false || record.found === false) return null
  if (!Array.isArray(record.nodes)) return null
  const app = record.app
  const appHint: MeetingApp | undefined =
    app === 'zoom' || app === 'teams' || app === 'meet' || app === 'unknown' ? app : undefined
  return {
    atMs,
    appHint,
    title: typeof record.title === 'string' ? record.title.slice(0, 200) : undefined,
    nodes: record.nodes.filter((node): node is MeetingUiNode => !!node && typeof node === 'object')
  }
}

export function readWithTimeout<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  }) as Promise<T | null>
}

function runScript(file: string, args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFileNoShellOutput(
      file,
      args,
      { shell: false, timeout: READ_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(null)
          return
        }
        resolve(stdout)
      }
    )
  })
}

function runtimeFor(env: MeetingUiReadEnv, platform: string): { packaged: boolean; probe: OsPermissionProbes } {
  const needsRuntime = env.packaged === undefined || env.osProbe === undefined
  const runtime = needsRuntime ? currentMeetingUiRuntime() : null
  return {
    packaged: env.packaged ?? runtime?.packaged ?? true,
    probe: env.osProbe ?? runtime?.osProbe ?? { platform }
  }
}

/** One read of the front meeting window. Null on every failure. Never logs the window text. */
export async function readPlatformMeetingUi(env: MeetingUiReadEnv = {}): Promise<MeetingUiSnapshot | null> {
  const platform = env.platform ?? process.platform
  const { packaged, probe } = runtimeFor(env, platform)
  if (platform === 'darwin') {
    const allowed = await meetingUiDarwinGranted({
      platform: 'darwin',
      accessibilityTrusted: probe.accessibilityTrusted,
      automationStatus: probe.automationStatus
    })
    if (!allowed) return null
  }
  const scripts = meetingUiScriptCandidates({
    platform,
    resourcesPath: env.resourcesPath ?? process.resourcesPath ?? '',
    cwd: env.cwd ?? process.cwd(),
    packaged
  })
  const atMs = env.now?.() ?? Date.now()
  for (const script of scripts) {
    if (!(await fileExists(script))) continue
    const spawn = meetingUiSpawn(platform, script)
    if (!spawn) continue
    const stdout = await readWithTimeout(runScript(spawn.file, spawn.args), READ_TIMEOUT_MS + 200)
    // A crash or a timeout has no answer, so the dev script may still run.
    // Any answer, including "no window", stops. A second spawn would repeat the walk.
    if (stdout == null || stdout.length === 0) continue
    return snapshotFromHelperStdout(stdout, atMs)
  }
  return null
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}
