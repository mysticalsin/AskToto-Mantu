import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { COACH_CONSENT_RETENTION_DAYS, type ConsentState } from '@shared/live-coach/consent'
import { atomicSavedWrite } from '../../infra/storage/atomic-saved-write'
import { createSealedScopedStore, type SealedScope } from '../../infra/storage/sealed-scoped-store'
import { ownerPartitionScope } from '../../lifecycle/owner-partition-scope'

/** A decision is only useful while its meeting is near; the oldest go first so the file stays small. */
const MAX_RECORDS = 500

/** How long a decision is kept (the PRD default); the data disclosure states the same number. */
const RETENTION_MS = COACH_CONSENT_RETENTION_DAYS * 24 * 60 * 60 * 1000

const RecordSchema = z
  .object({ meetingKey: z.string().regex(/^\d{1,16}$/), state: z.enum(['accepted', 'refused']), at: z.number() })
  .strict()
const DocSchema = z
  .object({
    v: z.literal(1),
    partitionId: z.string().regex(/^(?:legacy|[0-9a-f]{24})$/),
    ownerKey: z.string().regex(/^[0-9a-f]{64}$/),
    tenantKey: z.string().regex(/^[0-9a-f]{64}$/),
    records: z.array(RecordSchema).max(MAX_RECORDS)
  })
  .strict()
type Doc = z.infer<typeof DocSchema>

export interface CoachConsent {
  /**
   * `unset` when nothing is recorded and whenever the store cannot answer: no answer never means yes. With
   * `notBefore`, a decision recorded earlier than that moment (main's clock, epoch ms) counts as unset.
   */
  get(meetingKey: string, notBefore?: number): Promise<ConsentState>
  /** True only when the decision was written for the owner in force. */
  set(meetingKey: string, state: 'accepted' | 'refused'): Promise<boolean>
}

export interface CoachConsentStoreDeps {
  io: {
    read(partitionId: string): Promise<Buffer | null>
    write(partitionId: string, data: Buffer): Promise<void>
  }
  seal(plain: string): Buffer
  open(sealed: Buffer): string
  scope(): SealedScope | null
  now?(): number
}

/** The consent decisions, sealed and bound to the owner and tenant in force. */
export function createCoachConsentStore(deps: CoachConsentStoreDeps): CoachConsent {
  const core = createSealedScopedStore<Doc>({
    schema: DocSchema,
    empty: (scope) => ({ v: 1, ...scope, records: [] }),
    io: deps.io,
    seal: deps.seal,
    open: deps.open,
    scope: deps.scope
  })
  const now = deps.now ?? Date.now
  /** Decisions older than the retention window are gone as soon as the store is read or written. */
  const fresh = (doc: Doc): Doc['records'] => doc.records.filter((r) => now() - r.at <= RETENTION_MS)
  return {
    async get(meetingKey, notBefore = 0) {
      const result = await core.transact((doc) => {
        const records = fresh(doc)
        const found = records.find((r) => r.meetingKey === meetingKey)
        const value: ConsentState = found && found.at >= notBefore ? found.state : 'unset'
        return records.length === doc.records.length
          ? { commit: false, value }
          : { commit: true, doc: { ...doc, records }, value }
      })
      return result.ok ? result.value : 'unset'
    },
    async set(meetingKey, state) {
      const result = await core.transact((doc) => {
        const others = fresh(doc).filter((r) => r.meetingKey !== meetingKey)
        const records = [...others, { meetingKey, state, at: now() }].slice(-MAX_RECORDS)
        return { commit: true, doc: { ...doc, records }, value: true }
      })
      return result.ok
    }
  }
}

/** The production consent store: `<userData>/live-coach/<partition>.bin`, one sealed file per memory partition. */
export function createCoachConsent(
  userDataDir: string,
  ownerSession: { currentOwnerKey(): string | null; currentTenantKey(): string | null },
  codec: { seal(plain: string): Buffer; open(sealed: Buffer): string },
  /** Defaults to G19's partition in force; a test seam. */
  partition?: () => string | null
): CoachConsent {
  const folder = (): string => join(userDataDir, 'live-coach')
  const file = (partitionId: string): string => {
    if (!/^(?:legacy|[0-9a-f]{24})$/.test(partitionId)) throw new Error('invalid memory partition')
    return join(folder(), `${partitionId}.bin`)
  }
  return createCoachConsentStore({
    io: {
      async read(partitionId) {
        try {
          return await readFile(file(partitionId))
        } catch (error) {
          if ((error as { code?: unknown } | null)?.code === 'ENOENT') return null
          throw error
        }
      },
      async write(partitionId, data) {
        const target = file(partitionId)
        await mkdir(folder(), { recursive: true, mode: 0o700 })
        await atomicSavedWrite(target, data)
      }
    },
    seal: codec.seal,
    open: codec.open,
    scope: ownerPartitionScope({ ownerSession, partition })
  })
}
