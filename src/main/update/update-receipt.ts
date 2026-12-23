import { readFile, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { atomicSavedWrite } from '../infra/storage/atomic-saved-write'
import type { InstallReceipt } from './update-lifecycle'

const RECEIPT_FILE = 'update-receipt.json'
const MAX_RECEIPT_BYTES = 4096
const VERSION = z.string().regex(/^\d+(?:\.\d+){1,3}$/)
const ReceiptSchema = z
  .object({
    schema: z.literal(1),
    fromVersion: VERSION,
    toVersion: VERSION,
    at: z.number().int().nonnegative(),
    started: z.boolean().optional(),
    quarantinedFrom: VERSION.optional()
  })
  .strict()

/** A file in userData that is small by construction; anything bigger, unreadable or not JSON is absent. */
async function readSmallJson(file: string): Promise<unknown> {
  try {
    if ((await stat(file)).size > MAX_RECEIPT_BYTES) return null
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

/** The install receipt: versions, a timestamp and whether the installer was started. A missing, oversized or malformed file counts as absent. */
export async function readInstallReceipt(userDataDir: string): Promise<InstallReceipt | null> {
  const parsed = ReceiptSchema.safeParse(await readSmallJson(join(userDataDir, RECEIPT_FILE)))
  return parsed.success ? parsed.data : null
}

/** Written atomically once a verified update is staged (it may install on a quit) and again right before a relaunch,
 *  so the next boot can tell a finished install from one that never happened. */
export async function writeInstallReceipt(userDataDir: string, receipt: InstallReceipt): Promise<void> {
  await atomicSavedWrite(join(userDataDir, RECEIPT_FILE), Buffer.from(JSON.stringify(receipt)))
}

const FAILED_FILE = 'update-failed-version.json'
const FailedSchema = z.object({ version: VERSION }).strict()

/** The version whose helper check failed here. Kept apart from the receipt, which the rollback install consumes. */
export async function readFailedVersion(userDataDir: string): Promise<string | null> {
  const parsed = FailedSchema.safeParse(await readSmallJson(join(userDataDir, FAILED_FILE)))
  return parsed.success ? parsed.data.version : null
}

/** `null` forgets it. */
export async function writeFailedVersion(userDataDir: string, version: string | null): Promise<void> {
  const file = join(userDataDir, FAILED_FILE)
  if (version) await atomicSavedWrite(file, Buffer.from(JSON.stringify({ version })))
  else
    await unlink(file).catch(() => {
      /* already gone */
    })
}

export async function clearInstallReceipt(userDataDir: string): Promise<void> {
  await unlink(join(userDataDir, RECEIPT_FILE)).catch(() => {
    /* already gone */
  })
}
