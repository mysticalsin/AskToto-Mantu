/**
 * Display names noted when a send consumes composer files. Bytes of the file are not kept.
 * `dock` is the composer key the overlay uses when the send is not bound to one conversation id.
 * Names are also written beside the sealed conversation store so a relaunch can still copy them.
 * Each account of this computer has its own list: its own names, and its own file.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { localMark } from '../../memory-partition/item-owner'
import { isAskId, safeAttachmentName, type AskAttachment } from './ask-document'

type Ledger = { names: Map<string, AskAttachment[]>; hydrated: boolean }
/** By account mark. */
const ledgers = new Map<string, Ledger>()
const MAX_ATTACHMENTS = 10
const LEDGER_NAME = 'ask-attachment-names.json'
let generation = 0
let ledgerDir: string | null = null
let disk: Promise<void> = Promise.resolve()

function openLedger(): Ledger {
  const mark = localMark()
  let ledger = ledgers.get(mark)
  if (!ledger) ledgers.set(mark, (ledger = { names: new Map(), hydrated: false }))
  return ledger
}

const ledgerFile = (dir: string): string => join(dir, LEDGER_NAME.replace(/(?=\.)/, localMark()))

/** Directory of the sealed conversation store. Null in tests that only exercise the process map. */
export function bindAskAttachmentLedger(dir: string | null): void {
  ledgerDir = dir
  for (const ledger of ledgers.values()) ledger.hydrated = false
}

/** The open account's waiting names were erased from disk: a later note must not write them back. */
export function forgetAskAttachments(): void {
  ledgers.delete(localMark())
  generation += 1
}

export function resetAskAttachments(): void {
  ledgers.clear()
  generation = 0
}

function persist(): Promise<void> {
  const dir = ledgerDir
  if (!dir) return Promise.resolve()
  // Both are taken now: the account may change before the write runs.
  const snapshot = Object.fromEntries(openLedger().names)
  const target = ledgerFile(dir)
  const write = disk
    .then(async () => {
      await mkdir(dir, { recursive: true, mode: 0o700 })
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
  const ledger = openLedger()
  if (ledger.hydrated || ledger.names.size > 0 || !ledgerDir) {
    ledger.hydrated = true
    return
  }
  ledger.hydrated = true
  try {
    const raw = await readFile(ledgerFile(ledgerDir), 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    for (const [key, items] of Object.entries(parsed)) {
      if (!key) continue
      const next = accepted(items)
      if (next.length) ledger.names.set(key, next)
    }
  } catch {
    // A missing or unreadable ledger leaves the map empty. The sealed store is untouched.
  }
}

/** Bumps when a name is noted. A migration that sees a newer value does not treat the pass as finished. */
export function askAttachmentGeneration(): number {
  return generation
}

export function noteAskAttachments(key: string, items: readonly { name: string; bytes: number }[]): Promise<void> {
  if (!key) return Promise.resolve()
  const next: AskAttachment[] = []
  for (const item of items) {
    const name = safeAttachmentName(item.name)
    if (!name || !Number.isInteger(item.bytes) || item.bytes < 0) continue
    next.push({ name, bytes: item.bytes })
  }
  if (!next.length) return Promise.resolve()
  const pending = openLedger().names
  const prev = pending.get(key) ?? []
  pending.set(key, [...prev, ...next].slice(-MAX_ATTACHMENTS))
  generation += 1
  return persist()
}

export function hasPendingAskAttachments(): boolean {
  return openLedger().names.size > 0
}

/** Names for one ask. Composer keys that are not a conversation id ride on the single newest ask. */
export function attachmentsForAsk(id: string, newest: boolean): AskAttachment[] {
  const pending = openLedger().names
  const own = pending.get(id) ?? []
  if (!newest) return own.slice(-MAX_ATTACHMENTS)
  const extra: AskAttachment[] = []
  for (const [key, items] of pending) {
    if (key !== id && !isAskId(key)) extra.push(...items)
  }
  return [...own, ...extra].slice(-MAX_ATTACHMENTS)
}

export function clearNotedAttachments(ids: readonly string[], clearComposer: boolean): void {
  const pending = openLedger().names
  for (const id of ids) pending.delete(id)
  if (clearComposer) {
    for (const key of [...pending.keys()]) {
      if (!isAskId(key)) pending.delete(key)
    }
  }
  persist()
}
