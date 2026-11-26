import { appendFile, chmod, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DATA_STORES } from '@shared/data-store-inventory'
import { PersonErasureReceiptSchema, type PersonErasureReceipt } from '@shared/person-erasure'
import type { ForgetResult } from '../../brain/forget-person'

/**
 * Forgetting one person, as a data-rights action (BRAIN-S4). The brain does the erasing (brain/forget-person.ts); this
 * module is the data-rights half: it takes the stores this erasure cannot reach from the data-store inventory
 * (`onPersonForget: 'external'`), writes a content-free receipt next to the full-erasure receipts, and audits it.
 * The receipt log is kept on purpose, like the erasure receipts: it is the proof that the request was carried out.
 */

/** `<userData>/data-rights/person-erasure-receipts.jsonl` (the same inventoried `data-rights` folder). */
export const personErasureReceiptLogFile = (userDataDir: string): string =>
  join(userDataDir, 'data-rights', 'person-erasure-receipts.jsonl')

export async function appendPersonErasureReceipt(file: string, receipt: PersonErasureReceipt): Promise<void> {
  const line = `${JSON.stringify(PersonErasureReceiptSchema.parse(receipt))}\n`
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  await appendFile(file, line, { mode: 0o600 })
  await chmod(file, 0o600).catch(() => undefined)
}

/** Stores a person erasure leaves to someone else, from the inventory (never hard-coded here). */
export function personErasureExceptions(): PersonErasureReceipt['exceptions'] {
  return DATA_STORES.filter((e) => e.onPersonForget === 'external').map((e) => ({
    store: e.id,
    code: e.reason ?? 'external'
  }))
}

export interface PersonErasureDeps {
  forget(id: string): Promise<ForgetResult>
  appendReceipt(receipt: PersonErasureReceipt): Promise<void>
  now(): number
  newId(): string
  audit?(detail: Record<string, unknown>): void
}

/** Erase one person and record the receipt. A person who was not found writes no receipt (nothing was erased). */
export async function erasePerson(deps: PersonErasureDeps, id: string): Promise<ForgetResult> {
  const result = await deps.forget(id)
  if (!result.ok || !result.found) return result
  const receipt: PersonErasureReceipt = {
    receiptId: deps.newId(),
    at: deps.now(),
    idHash: result.idHash,
    complete: result.complete,
    counts: result.counts,
    exceptions: personErasureExceptions()
  }
  try {
    await deps.appendReceipt(receipt)
  } catch {
    // The erasure itself succeeded; a receipt that cannot be written is reported by the caller's audit, not by undoing it.
    deps.audit?.({ receiptWritten: false, idHash: result.idHash })
    return result
  }
  deps.audit?.({
    receiptWritten: true,
    idHash: result.idHash,
    complete: result.complete,
    exceptions: receipt.exceptions.length
  })
  return result
}
