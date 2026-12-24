/**
 * sign-in-files.ts: the files the sign-in check stands on, read once for all who ask.
 *
 * "May this person use the app?" is asked on every cursor tick, settings read and message from a window, and one
 * answer used to open the machine policy, the person's own policy and the "was signed in" mark about ten times: a
 * resting app made more than a hundred file calls a second. In the running app one reading now serves for a second.
 * A change from outside (IT replaces the policy) counts up to a second later; our own writes call forgetSignInFiles
 * and count at once. Until reuseSignInFiles is called (tests, tools) every question reads the disk.
 */
import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readTrustedAdminManaged } from './win-security'

export const SIGN_IN_FILES_REUSE_MS = 1_000

let reuse = false
const kept = new Map<string, { at: number; value: unknown }>()

/** Main's wiring calls this once, before the first window. */
export function reuseSignInFiles(): void {
  reuse = true
}

/** After every write or removal of one of these files by the app itself. */
export function forgetSignInFiles(): void {
  kept.clear()
}

/** What `read` says about the file at `path`, or what it said less than a second ago. */
export function signInFile<T>(path: string, read: () => T): T {
  if (!reuse) return read()
  const at = performance.now()
  const last = kept.get(path)
  if (last && at - last.at < SIGN_IN_FILES_REUSE_MS) return last.value as T
  const value = read()
  kept.set(path, { at, value })
  return value
}

/** The machine policy when an administrator wrote it, else null (see readTrustedAdminManaged). */
export const adminPolicyText = (): string | null => signInFile('machine policy', () => readTrustedAdminManaged())

/** The person's own managed-config.json as it is, or null. It is read by path: it carries no trust boundary. */
export function userPolicyText(): string | null {
  const path = join(app.getPath('userData'), 'managed-config.json')
  return signInFile(path, () => {
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return null
    }
  })
}
