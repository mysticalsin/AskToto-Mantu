/**
 * Display names noted when a send consumes composer files. Bytes of the file are not kept.
 * `dock` is the composer key the overlay uses when the send is not bound to one conversation id.
 * Names are also written beside the sealed conversation store so a relaunch can still copy them.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isAskId, safeAttachmentName, type AskAttachment } from './ask-document'

const pending = new Map<string, AskAttachment[]>()
const MAX_ATTACHMENTS = 10
const LEDGER_NAME = 'ask-attachment-names.json'
let generation = 0
let ledgerDir: string | null = null
let disk: Promise<void> = Promise.resolve()
let hydrated = false

/** Directory of the sealed conversation store. Null in tests that only exercise the process map. */
export function bindAskAttachmentLedger(dir: string | null): void {
  ledgerDir = dir
  hydrated = false
}

export function resetAskAttachments(): void {
  pending.clear()
  generation = 0
  hydrated = false
}

function remembered(): Record<string, AskAttachment[]> {
  return Object.fromEntries(pending)
}

function persist(): Promise<void> {
  const dir = ledgerDir
  if (!dir) return Promise.resolve()
  const snapshot = remembered()
  const write = disk
    .then(async () => {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const target = join(dir, LEDGER_NAME)
      await writeFile(target, JSON.stringify(snapshot), { mode: 0o600 })
    })
    .catch(() => undefined)
  disk = write
  return write
}

function accepted(items: unknown): AskAttachment[] {
  if (!Array.isArray(items)) return []
  const next: AskAttachment[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const record = item as { name?: unknown; bytes?: unknown }
    const name = typeof record.name === 'string' ? safeAttachmentName(record.name) : null
    if (!name || typeof record.bytes !== 'number' || !Number.isInteger(record.bytes) || record.bytes < 0) continue
    next.push({ name, bytes: record.bytes })
    if (next.length >= MAX_ATTACHMENTS) break
  }
  return next
}

/** Load names noted by a previous process. A map that already has names wins over the file. */
export async function hydrateAskAttachments(): Promise<void> {
  await disk
  if (hydrated || pending.size > 0 || !ledgerDir) {
    hydrated = true
    return
  }
  hydrated = true
  try {
    const raw = await readFile(join(ledgerDir, LEDGER_NAME), 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    for (const [key, items] of Object.entries(parsed)) {
      if (!key) continue
      const next = accepted(items)
      if (next.length) pending.set(key, next)
    }
  } catch {
    // A missing or unreadable ledger leaves the map empty. The sealed store is untouched.
  }
}

/** Bumps when a name is noted. A migration that sees a newer value does not treat the pass as finished. */
export function askAttachmentGeneration(): number {
  return generation
}

export function noteAskAttachments(
  key: string,
  items: readonly { name: string; bytes: number }[]
): Promise<void> {
  if (!key) return Promise.resolve()
  const next: AskAttachment[] = []
  for (const item of items) {
    const name = safeAttachmentName(item.name)
    if (!name || !Number.isInteger(item.bytes) || item.bytes < 0) continue
    next.push({ name, bytes: item.bytes })
  }
  if (!next.length) return Promise.resolve()
  const prev = pending.get(key) ?? []
  pending.set(key, [...prev, ...next].slice(-MAX_ATTACHMENTS))
  generation += 1
  return persist()
}

export function hasPendingAskAttachments(): boolean {
  return pending.size > 0
}

/** Names for one ask. Composer keys that are not a conversation id ride on the single newest ask. */
export function attachmentsForAsk(id: string, newest: boolean): AskAttachment[] {
  const own = pending.get(id) ?? []
  if (!newest) return own.slice(-MAX_ATTACHMENTS)
  const extra: AskAttachment[] = []
  for (const [key, items] of pending) {
    if (key !== id && !isAskId(key)) extra.push(...items)
  }
  return [...own, ...extra].slice(-MAX_ATTACHMENTS)
}

export function clearNotedAttachments(ids: readonly string[], clearComposer: boolean): void {
  for (const id of ids) pending.delete(id)
  if (clearComposer) {
    for (const key of [...pending.keys()]) {
      if (!isAskId(key)) pending.delete(key)
    }
  }
  persist()
}
