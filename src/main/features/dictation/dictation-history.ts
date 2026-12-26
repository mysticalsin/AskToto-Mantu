/**
 * The dictation history: the last 50 things Métis typed for the person, kept only if they asked for dictated text to be
 * remembered (`rememberText`, off by default).
 *
 * It sits beside the personal dictionary and follows the same rules: one sealed record per memory partition
 * (`<root>/<partition>.dh1`, AES-256-GCM with the partition bound in as additional data), an unreadable file is reported
 * `unavailable` and never overwritten, an entry of another partition is neither read nor changed, and nothing here logs or
 * audits text. Only main writes an entry, after a verified insertion, and only while `enabled()` says text may be kept.
 * Reading and deleting never need that switch: turning "remember" off must not trap what was kept before.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  DICTATION_HISTORY_MAX,
  DICTATION_HISTORY_TEXT_MAX_CHARS,
  type DictationHistoryEntry,
  type DictationHistoryList
} from '@shared/dictation-library'
import { atomicSavedWrite } from '../../infra/storage/atomic-saved-write'
import type { MemoryKeyring } from './dictation-memory-crypto'

export interface DictationHistoryDeps {
  /** `<userData>/dictation-memory/history`. Created on first write. */
  rootDir(): string
  keyring: MemoryKeyring
  /** The memory partition in force (G19), on every use; null when none is open: the history is then unavailable. */
  partition(): string | null
  /** Lifecycle generation of the owner of this history; changes on revoke or disposal. */
  ownerEpoch?(): number
  /** Whether dictated text may be recorded right now (signed in, dictation on, "remember" on, not summary-only). */
  enabled(): boolean
  now(): number
  newId?(): string
  /** Test seam: may only tighten the cap. */
  maxEntries?: number
}

export interface DictationHistory {
  list(): Promise<DictationHistoryList>
  append(text: string): Promise<{ recorded: boolean }>
  remove(id: string): Promise<boolean>
  /** Deletes the whole history of this partition, readable or not. Returns how many entries there were. */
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
            text: z.string().min(1).max(DICTATION_HISTORY_TEXT_MAX_CHARS),
            atMs: z.number().int().nonnegative()
          })
          .strict()
      )
      .max(DICTATION_HISTORY_MAX)
  })
  .strict()
type Stored = z.infer<typeof FileSchema>

const PARTITION = /^(?:legacy|[0-9a-f]{24,32})$/
const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'

export function createDictationHistory(deps: DictationHistoryDeps): DictationHistory {
  const cap = Math.min(DICTATION_HISTORY_MAX, deps.maxEntries ?? DICTATION_HISTORY_MAX)
  const newId = deps.newId ?? ((): string => randomBytes(16).toString('hex'))
  let chain: Promise<unknown> = Promise.resolve()
  /** One writer at a time: two dictations finishing together are both kept, in order. */
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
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
  const epochOf = (): number | null => {
    if (!deps.ownerEpoch) return 0
    try {
      const epoch = deps.ownerEpoch()
      return Number.isSafeInteger(epoch) && epoch >= 0 ? epoch : null
    } catch {
      return null
    }
  }
  const current = (partition: string, epoch: number): boolean => partitionOf() === partition && epochOf() === epoch
  const pathOf = (partition: string): string => join(deps.rootDir(), `${partition}.dh1`)
  const aadOf = (partition: string): string => `dictation-history:${partition}`
  const owner = (): { partition: string; epoch: number } | null => {
    const partition = partitionOf()
    const epoch = epochOf()
    return partition && epoch !== null ? { partition, epoch } : null
  }

  type Load = { status: 'ok'; stored: Stored } | { status: 'unavailable' }

  async function load(partition: string, epoch: number): Promise<Load> {
    let bytes: Buffer
    try {
      if (!current(partition, epoch)) return { status: 'unavailable' }
      bytes = await readFile(pathOf(partition))
    } catch (error) {
      if (!current(partition, epoch)) return { status: 'unavailable' }
      return isMissing(error) ? { status: 'ok', stored: { v: 1, partition, entries: [] } } : { status: 'unavailable' }
    }
    try {
      const opened = await deps.keyring.open(bytes, aadOf(partition))
      if (!opened || !current(partition, epoch)) return { status: 'unavailable' }
      const parsed = FileSchema.safeParse(JSON.parse(opened.toString('utf8')))
      return parsed.success && parsed.data.partition === partition
        ? { status: 'ok', stored: parsed.data }
        : { status: 'unavailable' }
    } catch {
      return { status: 'unavailable' }
    }
  }

  async function save(partition: string, epoch: number, stored: Stored): Promise<boolean> {
    try {
      if (!current(partition, epoch)) return false
      const sealed = await deps.keyring.seal(Buffer.from(JSON.stringify(stored), 'utf8'), aadOf(partition))
      if (!sealed || !current(partition, epoch)) return false
      await mkdir(deps.rootDir(), { recursive: true, mode: 0o700 })
      await atomicSavedWrite(pathOf(partition), sealed, () => {
        if (!current(partition, epoch)) throw new Error('History owner changed before replacement.')
      })
      return current(partition, epoch)
    } catch {
      return false
    }
  }

  const view = (entry: Stored['entries'][number]): DictationHistoryEntry => ({
    id: entry.id,
    text: entry.text,
    atMs: entry.atMs
  })

  return {
    async list() {
      const who = owner()
      if (!who) return { status: 'unavailable', entries: [] }
      const loaded = await serial(() => load(who.partition, who.epoch))
      if (loaded.status !== 'ok' || !current(who.partition, who.epoch)) return { status: 'unavailable', entries: [] }
      return { status: 'ok', entries: loaded.stored.entries.map(view) }
    },

    async append(raw) {
      const text = typeof raw === 'string' ? raw.trim() : ''
      if (text.length === 0 || text.length > DICTATION_HISTORY_TEXT_MAX_CHARS) return { recorded: false }
      let allowed = false
      try {
        allowed = deps.enabled()
      } catch {
        allowed = false
      }
      const who = owner()
      if (!allowed || !who) return { recorded: false }
      return serial(async () => {
        const loaded = await load(who.partition, who.epoch)
        if (loaded.status !== 'ok' || !current(who.partition, who.epoch)) return { recorded: false }
        const entries = [{ id: newId(), text, atMs: deps.now() }, ...loaded.stored.entries].slice(0, cap)
        return { recorded: await save(who.partition, who.epoch, { v: 1, partition: who.partition, entries }) }
      })
    },

    async remove(id) {
      const who = owner()
      if (!who || !/^[0-9a-f]{32}$/.test(id)) return false
      return serial(async () => {
        const loaded = await load(who.partition, who.epoch)
        if (loaded.status !== 'ok' || !current(who.partition, who.epoch)) return false
        const entries = loaded.stored.entries.filter((entry) => entry.id !== id)
        if (entries.length === loaded.stored.entries.length) return false
        return save(who.partition, who.epoch, { v: 1, partition: who.partition, entries })
      })
    },

    async clear() {
      const who = owner()
      if (!who) return 0
      return serial(async () => {
        const loaded = await load(who.partition, who.epoch)
        const count = loaded.status === 'ok' ? loaded.stored.entries.length : 0
        if (!current(who.partition, who.epoch)) return 0
        try {
          await unlink(pathOf(who.partition))
        } catch (error) {
          if (!isMissing(error) || !current(who.partition, who.epoch)) return 0
        }
        return current(who.partition, who.epoch) ? count : 0
      })
    }
  }
}
