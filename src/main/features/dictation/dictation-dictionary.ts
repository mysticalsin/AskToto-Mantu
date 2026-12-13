/**
 * The personal dictation dictionary (G26): term to preferred spelling, learned from the owned span or typed by the person
 * ("My words", `addTerm`).
 *
 * What it learns from: a correction the person made inside Métis to text Métis itself dictated for them, passed as a
 * minted `OwnedSpan` (the original, which main holds) and the corrected text. `learnFromCorrection` refuses anything
 * that is not a minted span, so there is no path from a meeting transcript, another person's speech, a screen or a
 * field's readback. The one other way in is `addTerm`: a word the person typed into My words in Settings.
 *
 * Storage, per partition: `<userData>/dictation-memory/dictionary/<partition>.dd1`, one sealed record (AES-256-GCM,
 * the partition bound in as additional data). The partition is G19's active (tenant, owner) memory partition; with none
 * open the dictionary is unavailable. Another partition's file is neither read, changed nor deleted.
 *
 * Inspect and delete: `list`, `remove` (one entry) and `clear` (the whole dictionary). A delete never needs a span
 * and works on an unreadable file. A file that cannot be read is reported `unavailable` and never overwritten.
 *
 * Bounded (PROPOSED): 500 entries, the least recently updated evicted first; a term and its spelling at most 64
 * characters. Async fs only; nothing here logs or audits text.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { DictionaryEntry, DictionaryList } from '@shared/dictation-memory'
import { atomicSavedWrite } from '../../infra/storage/atomic-saved-write'
import type { MemoryKeyring } from './dictation-memory-crypto'
import { DICTATION_DICTIONARY_LIMITS, type DictationDictionaryLimits } from './dictation-memory-policy'
import { isOwnedSpan, type OwnedSpan } from './dictation-owned-span'
import { emitCorrectionLearned, emitDictionaryChanged, type LearnedCorrection } from './dictation-dictionary-changed'
import { extractTermCorrections } from './dictation-term-diff'

let dictionaryWriteGeneration = 0
const dictionaryWriteListeners = new Set<() => void>()
const dictationKeyDownListeners = new Set<() => void>()

function notifyListeners(listeners: Set<() => void>): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      /* a vocabulary listener must not fail the dictionary write or the key */
    }
  }
}

function bumpDictionaryWrites(): void {
  dictionaryWriteGeneration += 1
  notifyListeners(dictionaryWriteListeners)
}

/** Successful add, learn, remove, and clear. The vocabulary snapshot rebuilds when this changes. */
export function dictationDictionaryWriteGeneration(): number {
  return dictionaryWriteGeneration
}

/** Fired after each successful add, learn, remove, or clear. */
export function subscribeDictationDictionaryWrites(listener: () => void): () => void {
  dictionaryWriteListeners.add(listener)
  return () => {
    dictionaryWriteListeners.delete(listener)
  }
}

/** Dictation key-down. The vocabulary snapshot warms off this, not off the decode. */
export function subscribeDictationKeyDown(listener: () => void): () => void {
  dictationKeyDownListeners.add(listener)
  return () => {
    dictationKeyDownListeners.delete(listener)
  }
}

/** A dictation key went down. No listeners is a no-op. */
export function noteDictationKeyDown(): void {
  notifyListeners(dictationKeyDownListeners)
}

export interface DictationDictionaryDeps {
  /** `<userData>/dictation-memory/dictionary`. Created on first write. */
  rootDir(): string
  keyring: MemoryKeyring
  /** The memory partition in force (G19), on every use; null when none is open: the dictionary is then unavailable. */
  partition(): string | null
  /** Lifecycle generation supplied by the owner of this dictionary; changes on revoke/disposal. */
  ownerEpoch?(): number
  now(): number
  newId?(): string
  /** Test seam: may only tighten the policy. */
  limits?: Partial<DictationDictionaryLimits>
}

export interface DictationDictionary {
  list(): Promise<DictionaryList>
  /** Learned from a correction of text Métis itself dictated. Returns how many entries were added or updated. */
  learnFromCorrection(span: OwnedSpan, correctedText: string): Promise<{ learned: number }>
  /**
   * "My words": a word the person typed themselves (the one other way a term gets in). `preferred` is the spelling to
   * write; `heard` is optionally how it gets misheard (defaults to the word itself, lower-cased). Adding a word that is
   * already there replaces its spelling.
   */
  addTerm(input: { preferred: string; heard?: string }): Promise<{ added: boolean }>
  remove(id: string): Promise<boolean>
  /** Deletes every entry of this partition. Returns how many there were. */
  clear(): Promise<number>
}

const FileSchema = z
  .object({
    v: z.literal(1),
    partition: z.string().min(1).max(64),
    entries: z
      .array(
        z
          .object({
            id: z.string().regex(/^[0-9a-f]{32}$/),
            heard: z.string().min(1).max(128),
            preferred: z.string().min(1).max(128),
            count: z.number().int().positive(),
            createdAtMs: z.number().int().nonnegative(),
            updatedAtMs: z.number().int().nonnegative()
          })
          .strict()
      )
      .max(2_000)
  })
  .strict()
type Stored = z.infer<typeof FileSchema>
type StoredEntry = Stored['entries'][number]

/** G19 ids: `legacy` or 24 hex characters (32 is accepted for synthetic fixtures). */
const PARTITION = /^(?:legacy|[0-9a-f]{24,32})$/
// eslint-disable-next-line no-control-regex
const TERM_CONTROL = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/
/** One line, spaces collapsed, or null for empty, over-long or control-character input. */
function cleanTerm(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string' || TERM_CONTROL.test(raw)) return null
  const value = raw.trim().replace(/ +/g, ' ')
  return value.length > 0 && value.length <= max ? value : null
}
const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'

export function createDictationDictionary(deps: DictationDictionaryDeps): DictationDictionary {
  const limits: DictationDictionaryLimits = { ...DICTATION_DICTIONARY_LIMITS, ...deps.limits }
  const newId = deps.newId ?? ((): string => randomBytes(16).toString('hex'))
  let chain: Promise<unknown> = Promise.resolve()

  /** One writer at a time: concurrent corrections are applied in order and none is lost. */
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const run = chain.then(work, work)
    chain = run.catch(() => undefined)
    return run
  }

  const partitionOf = (): string | null => {
    try {
      const partition = deps.partition()
      return partition !== null && PARTITION.test(partition) ? partition : null
    } catch {
      return null
    }
  }
  const ownerEpochOf = (): number | null => {
    if (!deps.ownerEpoch) return 0
    try {
      const epoch = deps.ownerEpoch()
      return Number.isSafeInteger(epoch) && epoch >= 0 ? epoch : null
    } catch {
      return null
    }
  }
  const ownerIsCurrent = (partition: string, epoch: number): boolean =>
    partitionOf() === partition && ownerEpochOf() === epoch
  const pathOf = (partition: string): string => join(deps.rootDir(), `${partition}.dd1`)
  const aadOf = (partition: string): string => `dictation-dictionary:${partition}`

  type Load = { status: 'ok'; stored: Stored } | { status: 'unavailable' }

  async function load(partition: string, epoch: number): Promise<Load> {
    const empty: Stored = { v: 1, partition, entries: [] }
    let bytes: Buffer
    try {
      const path = pathOf(partition)
      if (!ownerIsCurrent(partition, epoch)) return { status: 'unavailable' }
      bytes = await readFile(path)
    } catch (error) {
      if (!ownerIsCurrent(partition, epoch)) return { status: 'unavailable' }
      return isMissing(error) ? { status: 'ok', stored: empty } : { status: 'unavailable' }
    }
    if (!ownerIsCurrent(partition, epoch)) return { status: 'unavailable' }
    try {
      const opened = await deps.keyring.open(bytes, aadOf(partition))
      if (!opened || !ownerIsCurrent(partition, epoch)) return { status: 'unavailable' }
      const parsed = FileSchema.safeParse(JSON.parse(opened.toString('utf8')))
      return parsed.success && parsed.data.partition === partition && ownerIsCurrent(partition, epoch)
        ? { status: 'ok', stored: parsed.data }
        : { status: 'unavailable' }
    } catch {
      return { status: 'unavailable' }
    }
  }

  async function save(partition: string, epoch: number, stored: Stored): Promise<boolean> {
    try {
      if (!ownerIsCurrent(partition, epoch)) return false
      const sealed = await deps.keyring.seal(Buffer.from(JSON.stringify(stored), 'utf8'), aadOf(partition))
      if (!sealed || !ownerIsCurrent(partition, epoch)) return false
      const root = deps.rootDir()
      if (!ownerIsCurrent(partition, epoch)) return false
      await mkdir(root, { recursive: true, mode: 0o700 })
      if (!ownerIsCurrent(partition, epoch)) return false
      const path = pathOf(partition)
      if (!ownerIsCurrent(partition, epoch)) return false
      await atomicSavedWrite(path, sealed, () => {
        if (!ownerIsCurrent(partition, epoch)) throw new Error('Dictionary owner changed before replacement.')
      })
      return ownerIsCurrent(partition, epoch)
    } catch {
      return false
    }
  }

  const view = (entry: StoredEntry): DictionaryEntry => ({
    id: entry.id,
    heard: entry.heard,
    preferred: entry.preferred,
    count: entry.count,
    updatedAtMs: entry.updatedAtMs
  })

  return {
    async list() {
      const partition = partitionOf()
      const epoch = ownerEpochOf()
      if (!partition || epoch === null) return { status: 'unavailable', entries: [] }
      const loaded = await serial(async (): Promise<Load> => {
        if (!ownerIsCurrent(partition, epoch)) return { status: 'unavailable' }
        const result = await load(partition, epoch)
        return result.status === 'ok' && ownerIsCurrent(partition, epoch) ? result : { status: 'unavailable' }
      })
      if (loaded.status !== 'ok' || !ownerIsCurrent(partition, epoch)) return { status: 'unavailable', entries: [] }
      const entries = [...loaded.stored.entries].sort(
        (a, b) => b.updatedAtMs - a.updatedAtMs || a.heard.localeCompare(b.heard)
      )
      return { status: 'ok', entries: entries.map(view) }
    },

    async learnFromCorrection(span, correctedText) {
      if (!isOwnedSpan(span) || typeof correctedText !== 'string') return { learned: 0 }
      const partition = partitionOf()
      const epoch = ownerEpochOf()
      if (!partition || epoch === null) return { learned: 0 }
      const pairs = extractTermCorrections(span.text, correctedText).filter(
        (pair) => pair.heard.length <= limits.maxTermChars && pair.preferred.length <= limits.maxTermChars
      )
      if (pairs.length === 0) return { learned: 0 }
      const learned = await serial(async (): Promise<{ learned: number; first?: LearnedCorrection }> => {
        if (!ownerIsCurrent(partition, epoch)) return { learned: 0 }
        const loaded = await load(partition, epoch)
        if (loaded.status !== 'ok' || !ownerIsCurrent(partition, epoch)) return { learned: 0 }
        const now = deps.now()
        let entries = [...loaded.stored.entries]
        let first: LearnedCorrection | undefined
        for (const pair of pairs) {
          const at = entries.findIndex((entry) => entry.heard === pair.heard)
          if (at >= 0) {
            const entry = entries[at]
            entries[at] =
              entry.preferred === pair.preferred
                ? { ...entry, count: entry.count + 1, updatedAtMs: now }
                : { ...entry, preferred: pair.preferred, count: 1, updatedAtMs: now }
            first ??= { heard: pair.heard, written: pair.preferred, undoId: entry.id }
          } else {
            const id = newId()
            entries.push({
              id,
              heard: pair.heard,
              preferred: pair.preferred,
              count: 1,
              createdAtMs: now,
              updatedAtMs: now
            })
            first ??= { heard: pair.heard, written: pair.preferred, undoId: id }
          }
        }
        if (entries.length > limits.maxEntries) {
          entries = [...entries].sort((a, b) => b.updatedAtMs - a.updatedAtMs).slice(0, limits.maxEntries)
        }
        const saved = (await save(partition, epoch, { v: 1, partition, entries })) && ownerIsCurrent(partition, epoch)
        if (!saved) return { learned: 0 }
        bumpDictionaryWrites()
        return { learned: pairs.length, first }
      })
      if (learned.learned > 0) {
        emitDictionaryChanged()
        if (learned.first) emitCorrectionLearned(learned.first)
      }
      return { learned: learned.learned }
    },

    async addTerm(input) {
      const preferred = cleanTerm(input?.preferred, limits.maxTermChars)
      const heardRaw = typeof input?.heard === 'string' && input.heard.trim().length > 0 ? input.heard : null
      const heard =
        heardRaw === null ? preferred?.toLowerCase() : cleanTerm(heardRaw, limits.maxTermChars)?.toLowerCase()
      const partition = partitionOf()
      const epoch = ownerEpochOf()
      if (!preferred || !heard || !partition || epoch === null) return { added: false }
      const added = await serial(async () => {
        if (!ownerIsCurrent(partition, epoch)) return { added: false }
        const loaded = await load(partition, epoch)
        if (loaded.status !== 'ok' || !ownerIsCurrent(partition, epoch)) return { added: false }
        const now = deps.now()
        let entries = [...loaded.stored.entries]
        const at = entries.findIndex((entry) => entry.heard === heard)
        if (at >= 0) entries[at] = { ...entries[at], preferred, updatedAtMs: now }
        else entries.push({ id: newId(), heard, preferred, count: 1, createdAtMs: now, updatedAtMs: now })
        if (entries.length > limits.maxEntries) {
          entries = [...entries].sort((a, b) => b.updatedAtMs - a.updatedAtMs).slice(0, limits.maxEntries)
        }
        const added = (await save(partition, epoch, { v: 1, partition, entries })) && ownerIsCurrent(partition, epoch)
        if (added) bumpDictionaryWrites()
        return { added }
      })
      if (added.added) emitDictionaryChanged()
      return added
    },

    async remove(id) {
      const partition = partitionOf()
      const epoch = ownerEpochOf()
      if (!partition || epoch === null || !/^[0-9a-f]{32}$/.test(id)) return false
      const removed = await serial(async () => {
        if (!ownerIsCurrent(partition, epoch)) return false
        const loaded = await load(partition, epoch)
        if (loaded.status !== 'ok' || !ownerIsCurrent(partition, epoch)) return false
        const entries = loaded.stored.entries.filter((entry) => entry.id !== id)
        if (entries.length === loaded.stored.entries.length || !ownerIsCurrent(partition, epoch)) return false
        const removed = (await save(partition, epoch, { v: 1, partition, entries })) && ownerIsCurrent(partition, epoch)
        if (removed) bumpDictionaryWrites()
        return removed
      })
      if (removed) emitDictionaryChanged()
      return removed
    },

    async clear() {
      const partition = partitionOf()
      const epoch = ownerEpochOf()
      if (!partition || epoch === null) return 0
      const cleared = await serial(async () => {
        if (!ownerIsCurrent(partition, epoch)) return 0
        const loaded = await load(partition, epoch)
        if (!ownerIsCurrent(partition, epoch)) return 0
        const stored = loaded.status === 'ok' ? loaded.stored.entries.length : 0
        const path = pathOf(partition)
        if (!ownerIsCurrent(partition, epoch)) return 0
        try {
          await unlink(path)
        } catch (error) {
          if (!isMissing(error) || !ownerIsCurrent(partition, epoch)) return 0
        }
        if (!ownerIsCurrent(partition, epoch)) return 0
        bumpDictionaryWrites()
        return stored
      })
      if (cleared > 0) emitDictionaryChanged()
      return cleared
    }
  }
}
