/**
 * receipt-log.ts: the durable, content-free record of every computer-control act (G39, CAP-24).
 *
 * One small file per owner partition. An entry is written BEFORE the helper is asked to act (`dispatching`) and settled
 * afterwards, so a crash of Métis itself between the two reads back as `interrupted`, never as done and never as
 * absent. What an entry holds, and all it may ever hold: the idempotency key, the action kind, a closed outcome word,
 * timestamps, the reconcile verdict and the link between an act and its one replay. Never a label, a value, a token,
 * an application name or a window: the log is evidence that something was tried, not a copy of what was on screen.
 *
 * Each operation reads, changes and rewrites the file, so an erasure of the partition's data wins and nothing here can
 * resurrect it from memory. Failure to read or write is an error to the caller (the supervisor then sends nothing);
 * an unrecognisable file is treated as empty, because the log is not what authorises a replay (the supervisor's own
 * in-memory record is, and it dies with the process).
 */
import { z } from 'zod'
import { COMPUTER_ACTIONS, type ComputerAction } from '@shared/computer-control'

export const RECEIPT_LOG_MAX_ENTRIES = 200

export const RECEIPT_STATES = ['dispatching', 'verified', 'unverified', 'failed', 'uncertain', 'interrupted'] as const
export type ComputerReceiptState = (typeof RECEIPT_STATES)[number]
export type ComputerReconcileVerdict = 'applied' | 'not_applied' | 'unknown'

const KeySchema = z.string().regex(/^[0-9a-f]{64}$/)
const EntrySchema = z
  .object({
    key: KeySchema,
    action: z.enum(COMPUTER_ACTIONS),
    state: z.enum(RECEIPT_STATES),
    startedAt: z.number().int().nonnegative(),
    endedAt: z.number().int().nonnegative().nullable(),
    reconciled: z.enum(['applied', 'not_applied', 'unknown']).nullable(),
    replayOf: KeySchema.nullable(),
    replayedBy: KeySchema.nullable()
  })
  .strict()
const DocSchema = z.object({ v: z.literal(1), entries: z.array(EntrySchema).max(RECEIPT_LOG_MAX_ENTRIES) }).strict()

export type ComputerReceiptEntry = z.infer<typeof EntrySchema>

/** Bytes by partition id. The only thing that touches disk. */
export interface ComputerReceiptIo {
  read(partitionId: string): Promise<string | null>
  write(partitionId: string, text: string): Promise<void>
}

export interface ComputerReceiptLogDeps {
  io: ComputerReceiptIo
  /** The memory partition in force, or null while none is open. */
  scope(): string | null
  now(): number
}

export interface ComputerReceiptLog {
  /** `duplicate` when the key is already on record. Throws when there is no partition or the write fails. */
  begin(entry: {
    key: string
    action: ComputerAction
    startedAt: number
    replayOf: string | null
  }): Promise<'ok' | 'duplicate'>
  settle(
    key: string,
    state: Exclude<ComputerReceiptState, 'dispatching' | 'interrupted'>,
    endedAt: number
  ): Promise<void>
  /** The act never reached the helper: no trace of it is kept. */
  drop(key: string): Promise<void>
  reconciled(key: string, verdict: ComputerReconcileVerdict): Promise<void>
  replayedBy(key: string, replayKey: string): Promise<void>
  /** The owner's entries, oldest first; empty without a partition. */
  entries(): Promise<readonly ComputerReceiptEntry[]>
}

const PARTITION = /^(?:legacy|[0-9a-f]{24})$/

export function createComputerReceiptLog(deps: ComputerReceiptLogDeps): ComputerReceiptLog {
  let tail: Promise<unknown> = Promise.resolve()
  /** Keys this process dispatched and has not settled: only these may stay `dispatching` on a reload. */
  const live = new Set<string>()

  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run)
    tail = next.catch(() => undefined)
    return next
  }

  const partition = (): string => {
    const id = deps.scope()
    if (!id || !PARTITION.test(id)) throw new Error('receipt_log_no_partition')
    return id
  }

  const load = async (id: string): Promise<ComputerReceiptEntry[]> => {
    const text = await deps.io.read(id)
    if (text === null) return []
    let doc: z.infer<typeof DocSchema>
    try {
      const parsed = DocSchema.safeParse(JSON.parse(text))
      if (!parsed.success) return []
      doc = parsed.data
    } catch {
      return []
    }
    return doc.entries.map((entry) =>
      entry.state === 'dispatching' && !live.has(entry.key) ? { ...entry, state: 'interrupted', endedAt: null } : entry
    )
  }

  const save = async (id: string, entries: ComputerReceiptEntry[]): Promise<void> => {
    let kept = entries
    // Bounded: the oldest settled entries go first; an act still in flight is never dropped.
    while (kept.length > RECEIPT_LOG_MAX_ENTRIES) {
      const oldest = kept.findIndex((entry) => entry.state !== 'dispatching')
      kept = oldest < 0 ? kept.slice(1) : kept.filter((_, index) => index !== oldest)
    }
    await deps.io.write(id, JSON.stringify({ v: 1, entries: kept }))
  }

  const update = (key: string, change: (entry: ComputerReceiptEntry) => ComputerReceiptEntry): Promise<void> =>
    serial(async () => {
      const id = partition()
      const entries = await load(id)
      const index = entries.findIndex((entry) => entry.key === key)
      if (index < 0) return
      entries[index] = change(entries[index] as ComputerReceiptEntry)
      await save(id, entries)
    })

  return {
    begin(entry) {
      return serial(async () => {
        const id = partition()
        const entries = await load(id)
        if (entries.some((existing) => existing.key === entry.key)) return 'duplicate'
        entries.push({
          key: entry.key,
          action: entry.action,
          state: 'dispatching',
          startedAt: entry.startedAt,
          endedAt: null,
          reconciled: null,
          replayOf: entry.replayOf,
          replayedBy: null
        })
        await save(id, entries)
        live.add(entry.key)
        return 'ok'
      })
    },
    async settle(key, state, endedAt) {
      await update(key, (entry) => ({ ...entry, state, endedAt }))
      live.delete(key)
    },
    async drop(key) {
      await serial(async () => {
        const id = partition()
        const entries = await load(id)
        await save(
          id,
          entries.filter((entry) => entry.key !== key)
        )
      })
      live.delete(key)
    },
    reconciled: (key, verdict) => update(key, (entry) => ({ ...entry, reconciled: verdict })),
    replayedBy: (key, replayKey) => update(key, (entry) => ({ ...entry, replayedBy: replayKey })),
    entries() {
      return serial(async () => {
        const id = deps.scope()
        if (!id || !PARTITION.test(id)) return []
        return load(id)
      })
    }
  }
}
