import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { CoachBriefSchema, type CoachBrief } from '@shared/live-coach/brief'
import { atomicSavedWrite } from '../../infra/storage/atomic-saved-write'
import { createSealedScopedStore, type SealedScope } from '../../infra/storage/sealed-scoped-store'
import { ownerPartitionScope } from '../../lifecycle/owner-partition-scope'
import type { BriefCachePort } from './brief-service'

/** Only the next few meetings are ever briefed; the oldest go first so the file stays small. */
const MAX_BRIEFS = 20

/** A saved brief with the guard it was built under. A file from before the guard existed has none and never hits. */
const SavedSchema = CoachBriefSchema.extend({ guard: z.string().max(200).optional() })

const DocSchema = z
  .object({
    v: z.literal(1),
    partitionId: z.string().regex(/^(?:legacy|[0-9a-f]{24})$/),
    ownerKey: z.string().regex(/^[0-9a-f]{64}$/),
    tenantKey: z.string().regex(/^[0-9a-f]{64}$/),
    briefs: z.array(SavedSchema).max(MAX_BRIEFS)
  })
  .strict()
type Doc = z.infer<typeof DocSchema>

export interface BriefCacheStoreDeps {
  io: {
    read(partitionId: string): Promise<Buffer | null>
    write(partitionId: string, data: Buffer): Promise<void>
  }
  seal(plain: string): Buffer
  open(sealed: Buffer): string
  scope(): SealedScope | null
  now?(): number
}

/** The saved pre-call briefs, sealed and bound to the owner and tenant in force. */
export function createBriefCacheStore(deps: BriefCacheStoreDeps): BriefCachePort {
  const core = createSealedScopedStore<Doc>({
    schema: DocSchema,
    empty: (scope) => ({ v: 1, ...scope, briefs: [] }),
    io: deps.io,
    seal: deps.seal,
    open: deps.open,
    scope: deps.scope
  })
  const now = deps.now ?? Date.now
  return {
    async get(meetingKey, freshMs, guard, scope) {
      const result = await core.transact((doc) => {
        const found = doc.briefs.find((b) => b.meetingKey === meetingKey)
        if (!found || found.guard !== guard || now() - found.refreshedAtMs > freshMs)
          return { commit: false, value: null }
        const { guard: _guard, ...brief } = found
        return { commit: false, value: brief }
      }, scope)
      return result.ok ? result.value : null
    },
    async put(brief: CoachBrief, guard: string, scope?: SealedScope) {
      await core.transact((doc) => {
        const briefs = [...doc.briefs.filter((b) => b.meetingKey !== brief.meetingKey), { ...brief, guard }].slice(
          -MAX_BRIEFS
        )
        return { commit: true, doc: { ...doc, briefs }, value: true }
      }, scope)
    }
  }
}

/** The production brief cache: `<userData>/live-coach-brief/<partition>.bin`, one sealed file per memory partition. */
export function createBriefCache(
  userDataDir: string,
  ownerSession: { currentOwnerKey(): string | null; currentTenantKey(): string | null },
  codec: { seal(plain: string): Buffer; open(sealed: Buffer): string },
  /** Defaults to G19's partition in force; a test seam. */
  partition?: () => string | null
): BriefCachePort {
  const folder = (): string => join(userDataDir, 'live-coach-brief')
  const file = (partitionId: string): string => {
    if (!/^(?:legacy|[0-9a-f]{24})$/.test(partitionId)) throw new Error('invalid memory partition')
    return join(folder(), `${partitionId}.bin`)
  }
  return createBriefCacheStore({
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
