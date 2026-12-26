/**
 * sign-in-files.ts: the company policy and the small files the sign-in check stands on.
 *
 * "May this person use the app?" is asked on every cursor tick, settings read and message from a window. In the running
 * app the answers come from memory (infra/storage/known-files.ts says when a change counts).
 */
import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { answersFromMemory, knownFile, textLater } from './infra/storage/known-files'
import {
  adminManagedConfigPath,
  lookAtMachinePolicy,
  readMachinePolicy,
  readTrustedAdminManaged,
  type MachinePolicy
} from './win-security'

/** The machine policy as the running app knows it: one look for everyone, so its text and state belong together. */
export const knownMachinePolicy = (): MachinePolicy =>
  knownFile(
    'policy',
    adminManagedConfigPath(),
    () => readMachinePolicy(),
    () => lookAtMachinePolicy()
  )

/** The machine policy when an administrator wrote it, else null (see readTrustedAdminManaged). */
export const adminPolicyText = (): string | null =>
  answersFromMemory() ? knownMachinePolicy().text : readTrustedAdminManaged()

/** What the file at `path` says, or null when there is none or it cannot be read. */
export const signInText = (path: string): string | null =>
  knownFile(
    'text',
    path,
    () => {
      try {
        return readFileSync(path, 'utf8')
      } catch {
        return null
      }
    },
    () => textLater(path)
  )

/** The person's own managed-config.json as it is, or null. It is read by path: it carries no trust boundary. */
export const userPolicyText = (): string | null => signInText(join(app.getPath('userData'), 'managed-config.json'))
