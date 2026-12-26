import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  GENERAL_CACHE_MAX_BYTES,
  GENERAL_CACHE_MAX_ENTRIES,
  GENERAL_CACHE_TTL_MS,
  matchGeneralCacheEntry,
  sameAsk,
  type CachedGeneralAnswer,
  type CacheMatchResult,
  type GeneralCacheKey
} from '@shared/general-answer-cache'
import type { GeneralAnswerCacheStats } from '@shared/general-answer-cache-settings'
import { meetingWithdrawals, onMeetingWithdrawn } from '../../infra/meeting-withdrawn'
import { atomicSavedWrite } from '../../infra/storage/atomic-saved-write'
import { createSealedScopedStore, type SealedScope } from '../../infra/storage/sealed-scoped-store'
import { ownerPartitionScope } from '../../lifecycle/owner-partition-scope'

const hex64 = z.string().regex(/^[0-9a-f]{64}$/)
const BasisSchema = z.object({
  brain: z.string().max(200),
  meetings: z
    .object({
      corpus: z.string().max(128),
      sources: z.array(z.object({ source: z.string().max(512), sourceRootId: hex64, sourceDigest: hex64 })).max(64),
      records: z
        .array(z.object({ kind: z.enum(['person', 'account', 'deal']), slug: z.string().max(200), digest: hex64 }))
        .max(64)
    })
    .optional()
})

const EntrySchema = z.object({
  exactKey: z.string().min(1).max(512),
  scopeKey: z.string().min(1).max(128),
  canonicalPrompt: z.string().min(1).max(400),
  basis: BasisSchema.optional(),
  answer: z.string().min(1).max(16_500),
  savedInputTokens: z.number().int().nonnegative(),
  savedOutputTokens: z.number().int().nonnegative(),
  createdAt: z.number().finite(),
  lastHitAt: z.number().finite(),
  hitCount: z.number().int().nonnegative(),
  answeredBy: z.object({ provider: z.string(), model: z.string(), tier: z.string(), steppedUp: z.boolean() }).optional()
})

const DocSchema = z
  .object({
    v: z.literal(1),
    partitionId: z.string().regex(/^(?:legacy|[0-9a-f]{24})$/),
    ownerKey: z.string().regex(/^[0-9a-f]{64}$/),
    tenantKey: z.string().regex(/^[0-9a-f]{64}$/),
    totalHits: z.number().int().nonnegative().default(0),
    estimatedTokensSaved: z.number().int().nonnegative().default(0),
    entries: z.array(EntrySchema).max(GENERAL_CACHE_MAX_ENTRIES)
  })
  .strict()
type Doc = z.infer<typeof DocSchema>

export interface GeneralAnswerCachePort {
  /** `accept` decides whether a matching answer still holds; only an accepted one counts as a hit. */
  lookup(
    key: GeneralCacheKey,
    scope?: SealedScope,
    accept?: (entry: CachedGeneralAnswer) => Promise<boolean>
  ): Promise<CacheMatchResult | null>
  drop(exactKey: string, scope?: SealedScope): Promise<void>
  /** Removes every answer built on meetings (a meeting was deleted or marked confidential). */
  dropMeetingAnswers(scope?: SealedScope): Promise<void>
  put(
    key: GeneralCacheKey,
    answer: string,
    tokens: { inputTokens: number; outputTokens: number; answeredBy?: CachedGeneralAnswer['answeredBy'] },
    scope?: SealedScope
  ): Promise<boolean>
  stats(scope?: SealedScope): Promise<GeneralAnswerCacheStats>
  clear(scope?: SealedScope): Promise<void>
  /** Drops the in-memory hot cache immediately (used on account switch / data erasure). */
  dropMemory(): void
}

export interface GeneralAnswerCacheStoreDeps {
  io: {
    read(partitionId: string): Promise<Buffer | null>
    write(partitionId: string, data: Buffer): Promise<void>
  }
  seal(plain: string): Buffer
  open(sealed: Buffer): string
  scope(): SealedScope | null
  now?(): number
  ttlMs?: number
  maxEntries?: number
  maxBytes?: number
}

function scopeTag(s: SealedScope): string {
  return `${s.partitionId}:${s.ownerKey}:${s.tenantKey}`
}

function entryBytes(e: CachedGeneralAnswer): number {
  const basis = e.basis?.meetings ? JSON.stringify(e.basis.meetings).length : 0
  return Buffer.byteLength(e.answer, 'utf8') + Buffer.byteLength(e.exactKey, 'utf8') + basis + 256
}

function pruneEntries(
  entries: CachedGeneralAnswer[],
  nowMs: number,
  ttlMs: number,
  maxEntries: number,
  maxBytes: number
): CachedGeneralAnswer[] {
  const live = entries.filter((e) => nowMs - e.createdAt <= ttlMs).sort((a, b) => a.lastHitAt - b.lastHitAt)
  let totalBytes = live.reduce((sum, e) => sum + entryBytes(e), 0)
  while (live.length > maxEntries || totalBytes > maxBytes) {
    const evicted = live.shift()
    if (!evicted) break
    totalBytes -= entryBytes(evicted)
  }
  return live
}

/**
 * Partition-scoped, sealed-at-rest LRU store for general-question answers with an in-memory
 * hot copy so repeated lookups resolve in <1ms without re-reading disk on every ask.
 */
export function createGeneralAnswerCacheStore(deps: GeneralAnswerCacheStoreDeps): GeneralAnswerCachePort {
  const now = deps.now ?? Date.now
  const ttlMs = deps.ttlMs ?? GENERAL_CACHE_TTL_MS
  const maxEntries = deps.maxEntries ?? GENERAL_CACHE_MAX_ENTRIES
  const maxBytes = deps.maxBytes ?? GENERAL_CACHE_MAX_BYTES

  const core = createSealedScopedStore<Doc>({
    schema: DocSchema,
    empty: (scope) => ({
      v: 1,
      ...scope,
      totalHits: 0,
      estimatedTokensSaved: 0,
      entries: []
    }),
    io: deps.io,
    seal: deps.seal,
    open: deps.open,
    scope: deps.scope
  })

  let hotScopeTag: string | null = null
  let hotDoc: Doc | null = null

  const resolveScope = (explicit?: SealedScope): SealedScope | null => explicit ?? deps.scope()

  async function ensureLoaded(scope: SealedScope): Promise<Doc | null> {
    const tag = scopeTag(scope)
    if (hotDoc && hotScopeTag === tag) return hotDoc
    const res = await core.transact((doc) => ({ commit: false, value: doc }), scope)
    if (!res.ok) return null
    hotScopeTag = tag
    hotDoc = res.value
    return hotDoc
  }

  /** Applies a removal to the stored document and the hot copy together. It queues behind a save in progress. */
  async function remove(gone: (e: CachedGeneralAnswer) => boolean, explicitScope?: SealedScope): Promise<void> {
    const scope = resolveScope(explicitScope)
    if (!scope) return
    const res = await core.transact((current) => {
      if (!current.entries.some(gone)) return { commit: false, value: current }
      const next: Doc = { ...current, entries: current.entries.filter((e) => !gone(e)) }
      return { commit: true, doc: next, value: next }
    }, scope)
    if (!res.ok) return
    hotScopeTag = scopeTag(scope)
    hotDoc = res.value
  }

  return {
    drop: (exactKey, scope) => remove((e) => sameAsk(e.exactKey) === sameAsk(exactKey), scope),
    dropMeetingAnswers: (scope) => remove((e) => !!e.basis?.meetings, scope),

    dropMemory() {
      hotScopeTag = null
      hotDoc = null
    },

    async lookup(key, explicitScope, accept) {
      const scope = resolveScope(explicitScope)
      if (!scope) return null
      const doc = await ensureLoaded(scope)
      if (!doc || doc.entries.length === 0) return null

      const nowMs = now()
      const hit = matchGeneralCacheEntry(key, doc.entries, nowMs, ttlMs)
      if (!hit || (accept && !(await accept(hit.entry)))) return null
      // Cleared, erased or signed out while the answer was being checked: nothing to serve.
      const held = hotScopeTag === scopeTag(scope) && hotDoc?.entries.some((e) => e.exactKey === hit.entry.exactKey)
      const current = resolveScope(explicitScope)
      if (!held || !current || scopeTag(current) !== scopeTag(scope)) return null

      const savedTotal = hit.entry.savedInputTokens + hit.entry.savedOutputTokens
      const bump = (from: Doc): Doc => {
        const found = from.entries.find((e) => e.exactKey === hit.entry.exactKey)
        if (!found) return from
        return {
          ...from,
          totalHits: from.totalHits + 1,
          estimatedTokensSaved: from.estimatedTokensSaved + savedTotal,
          entries: [
            ...from.entries.filter((e) => e !== found),
            { ...found, lastHitAt: nowMs, hitCount: found.hitCount + 1 }
          ]
        }
      }
      hotDoc = bump(hotDoc as Doc)
      // Persisted after the answer is on screen, and against the document as it is then, so it cannot
      // bring back anything that was cleared or erased in between.
      void core.transact((from) => ({ commit: true, doc: bump(from), value: true }), scope).catch(() => {})
      return { ...hit, entry: { ...hit.entry, lastHitAt: nowMs, hitCount: hit.entry.hitCount + 1 } }
    },

    async put(key, answer, tokens, explicitScope) {
      const scope = resolveScope(explicitScope)
      if (!scope) return false
      const nowMs = now()
      const { withdrawals, ...saved } = key
      const nextEntry: CachedGeneralAnswer = {
        ...saved,
        answer,
        savedInputTokens: Math.max(0, Math.round(tokens.inputTokens)),
        savedOutputTokens: Math.max(0, Math.round(tokens.outputTokens)),
        createdAt: nowMs,
        lastHitAt: nowMs,
        hitCount: 0,
        answeredBy: tokens.answeredBy
      }
      if (entryBytes(nextEntry) > maxBytes) return false

      const res = await core.transact<Doc | null>((doc) => {
        // A meeting was deleted while this answer was written: it may quote it, so it is not kept.
        if (withdrawals !== undefined && withdrawals !== meetingWithdrawals()) return { commit: false, value: null }
        // An answer from an older set of meetings can never be served again: it is not kept either.
        const corpus = key.basis?.meetings?.corpus
        const kept = doc.entries.filter(
          (e) => e.exactKey !== key.exactKey && (!corpus || !e.basis?.meetings || e.basis.meetings.corpus === corpus)
        )
        const merged = [...kept, nextEntry]
        const pruned = pruneEntries(merged, nowMs, ttlMs, maxEntries, maxBytes)
        const nextDoc: Doc = { ...doc, entries: pruned }
        return { commit: true, doc: nextDoc, value: nextDoc }
      }, scope)
      if (!res.ok || !res.value) return false
      hotScopeTag = scopeTag(scope)
      hotDoc = res.value
      return true
    },

    async stats(explicitScope) {
      const scope = resolveScope(explicitScope)
      if (!scope) return { entries: 0, hits: 0, estimatedTokensSaved: 0 }
      const doc = await ensureLoaded(scope)
      if (!doc) return { entries: 0, hits: 0, estimatedTokensSaved: 0 }
      const nowMs = now()
      const liveCount = doc.entries.filter((e) => nowMs - e.createdAt <= ttlMs).length
      return {
        entries: liveCount,
        hits: doc.totalHits,
        estimatedTokensSaved: doc.estimatedTokensSaved
      }
    },

    async clear(explicitScope) {
      const scope = resolveScope(explicitScope)
      hotScopeTag = null
      hotDoc = null
      if (!scope) return
      await core.transact(
        (doc) => ({
          commit: true,
          doc: { ...doc, totalHits: 0, estimatedTokensSaved: 0, entries: [] },
          value: true
        }),
        scope
      )
    }
  }
}

/**
 * Production sealed general-answer cache: `<userData>/general-answer-cache/<partition>.bin`.
 * One encrypted file per memory partition, erased on data-rights owner erasure.
 */
export function createGeneralAnswerCache(
  userDataDir: string,
  ownerSession: { currentOwnerKey(): string | null; currentTenantKey(): string | null },
  codec: { seal(plain: string): Buffer; open(sealed: Buffer): string },
  partition?: () => string | null
): GeneralAnswerCachePort {
  const folder = (): string => join(userDataDir, 'general-answer-cache')
  const file = (partitionId: string): string => {
    if (!/^(?:legacy|[0-9a-f]{24})$/.test(partitionId)) throw new Error('invalid memory partition')
    return join(folder(), `${partitionId}.bin`)
  }
  const scope = ownerPartitionScope({ ownerSession, partition })
  const store = createGeneralAnswerCacheStore({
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
    scope
  })
  onMeetingWithdrawn(async (everything) => {
    // Another account's file (or any file while signed out) cannot be opened to look inside: it goes whole.
    const mine = everything ? undefined : scope()?.partitionId
    const names = await readdir(folder()).catch(() => [])
    const others = names.filter((name) => name !== `${mine}.bin`)
    await Promise.all(others.map((name) => rm(join(folder(), name), { force: true })))
    if (mine) await store.dropMeetingAnswers()
    else store.dropMemory()
  })
  return store
}
