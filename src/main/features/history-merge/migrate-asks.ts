/**
 * Copy saved asks into history files. The sealed conversation store is never deleted here.
 * An existing file that cannot be read is left in place. A file that does not match is rewritten
 * only with a document that reads back identical to the source ask.
 */
import {
  askFileName,
  askHistoryDocument,
  askHistoryVerified,
  normalizeAsk,
  parseAskDocument,
  type SavedAsk
} from './ask-document'

export interface AskFile {
  name: string
  /** Null when the bytes could not be read. Those files are left in place. */
  text: string | null
}

export interface AskMigrationIo {
  files: readonly AskFile[]
  write(name: string, document: string): Promise<void>
  read(name: string): Promise<string | null>
}

export interface AskMigrationResult {
  copied: number
  already: number
  kept: number
  failed: number
}

export function askMigrationFingerprint(asks: readonly SavedAsk[]): string {
  return asks
    .map((ask) => JSON.stringify(normalizeAsk(ask) ?? { id: String(ask.id), invalid: true }))
    .sort()
    .join('\n')
}

function sameAsk(a: SavedAsk, b: SavedAsk): boolean {
  return JSON.stringify(normalizeAsk(a)) === JSON.stringify(normalizeAsk(b))
}

/** A relaunch has an empty name list. Names already on the ask file stay with that ask. */
function withStoredNames(ask: SavedAsk, existing: string | null): SavedAsk {
  if (ask.attachments.length > 0 || !existing) return ask
  const parsed = parseAskDocument(existing)
  if (!parsed || parsed.id !== ask.id || parsed.attachments.length === 0) return ask
  return { ...ask, attachments: parsed.attachments }
}

export async function migrateAsksIntoHistory(
  asks: readonly SavedAsk[],
  io: AskMigrationIo
): Promise<AskMigrationResult> {
  const result: AskMigrationResult = { copied: 0, already: 0, kept: 0, failed: 0 }
  const groups = new Map<string, SavedAsk[]>()
  for (const ask of asks) {
    const list = groups.get(ask.id) ?? []
    list.push(ask)
    groups.set(ask.id, list)
  }
  for (const [id, group] of groups) {
    const name = askFileName(id)
    const normalized = group.map((ask) => normalizeAsk(ask))
    const conflict = normalized.some((ask) => !ask) || normalized.some((ask) => !sameAsk(group[0], ask!))
    if (!name || conflict) {
      result.failed += 1
      continue
    }
    const existing = io.files.find((file) => file.name === name)
    const ask = withStoredNames(group[0], existing?.text ?? null)
    if (existing && existing.text === null) {
      result.kept += 1
      continue
    }
    if (existing?.text && askHistoryVerified(existing.text, ask)) {
      result.already += 1
      continue
    }
    const document = askHistoryDocument(ask)
    if (!document) {
      result.failed += 1
      continue
    }
    try {
      await io.write(name, document)
      const back = await io.read(name)
      if (back && askHistoryVerified(back, ask)) result.copied += 1
      else result.failed += 1
    } catch {
      result.failed += 1
    }
  }
  return result
}

/** Skip a repeat of the same asks. A failed or unreadable file keeps the previous fingerprint so the next pass
 * retries. */
export async function settleAskMigration(
  asks: readonly SavedAsk[],
  pending: boolean,
  previous: string,
  io: AskMigrationIo
): Promise<{ fingerprint: string; clear: boolean; result: AskMigrationResult }> {
  const next = askMigrationFingerprint(asks)
  if (next === previous && !pending) {
    return { fingerprint: previous, clear: false, result: { copied: 0, already: 0, kept: 0, failed: 0 } }
  }
  const result = await migrateAsksIntoHistory(asks, io)
  const clear = result.failed === 0 && result.kept === 0
  return { fingerprint: clear ? next : previous, clear, result }
}
