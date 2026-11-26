/**
 * startup-reason.ts — why a launch quit during startup, as codes only (WIN-LONGPATH).
 *
 * A launch that quits before it opens userData (unsupported OS, lost single-instance lock) used to leave nothing
 * behind: exit code 0, no audit log, no window. This module records the reason somewhere that works even when
 * userData is unusable: one line on stderr and one small JSON file under os.tmpdir(). The record holds closed-vocabulary
 * codes, the userData path LENGTH and filesystem error codes. It never holds the path, a file name or any content.
 */
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export type StartupReasonCode = 'unsupported_os' | 'single_instance_lock_denied' | 'profile_path_too_long'

export interface ProfileProbe {
  /** `ok` or a Node error code (ENOENT, EACCES, ...) from creating the profile folder. */
  mkdir: string
  /** `ok` or a Node error code from creating and deleting a throwaway file inside it. */
  write: string
}

export interface StartupReason {
  code: StartupReasonCode
  platform: string
  /** Characters in the resolved userData path; the path itself is never recorded. */
  userDataLength: number | null
  probe: ProfileProbe | null
}

export const STARTUP_REASON_FILE = 'metis-startup-reason.json'
const SAFE_CODE = /^[A-Z0-9_]{1,32}$/

const errorCode = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && SAFE_CODE.test(code) ? code : 'UNKNOWN'
}

/** Can Node create the profile folder and a file in it? Separates a path Win32 refuses from one only Chromium refuses. */
export async function probeProfile(userData: string): Promise<ProfileProbe> {
  const probe: ProfileProbe = { mkdir: 'ok', write: 'ok' }
  try {
    await mkdir(userData, { recursive: true })
  } catch (error) {
    probe.mkdir = errorCode(error)
    probe.write = 'skipped'
    return probe
  }
  const file = join(userData, '.startup-probe')
  try {
    await writeFile(file, '')
  } catch (error) {
    probe.write = errorCode(error)
  } finally {
    // Always remove the throwaway file, even when the write half-succeeded, so nothing is left in userData.
    await unlink(file).catch(() => undefined)
  }
  return probe
}

/** Build the content-free record. */
export async function describeStartup(
  code: StartupReasonCode,
  userData: string | undefined,
  platform: string = process.platform,
  probe: (userData: string) => Promise<ProfileProbe> = probeProfile
): Promise<StartupReason> {
  return {
    code,
    platform,
    userDataLength: userData === undefined ? null : userData.length,
    probe: userData === undefined || code === 'unsupported_os' ? null : await probe(userData).catch(() => null)
  }
}

/** stderr line + tmp file. Never rejects. */
export async function recordStartupReason(reason: StartupReason, dir: string = tmpdir()): Promise<void> {
  const line = JSON.stringify({ ...reason, pid: process.pid, at: new Date().toISOString() })
  try {
    process.stderr.write(`[metis-startup] ${line}\n`)
  } catch {
    /* no stderr */
  }
  try {
    await writeFile(join(dir, STARTUP_REASON_FILE), `${line}\n`)
  } catch {
    /* tmp not writable: stderr already carried it */
  }
}

/** The one call startup-gate makes: describe, record, never reject. */
export async function reportStartupQuit(code: StartupReasonCode, userData: string | undefined): Promise<void> {
  try {
    await recordStartupReason(await describeStartup(code, userData))
  } catch {
    /* diagnostics must never change what the launch does */
  }
}

/** What claimStartup needs to leave a reason: the resolved userData path (length only is kept) and the reporter. */
export const startupDiagnostics = (app: { getPath(name: 'userData'): string }) => ({
  userData: app.getPath('userData'),
  report: reportStartupQuit
})
