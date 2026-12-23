import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  GENERAL_CACHE_MAX_BYTES,
  GENERAL_CACHE_MAX_ENTRIES,
  GENERAL_CACHE_TTL_MS,
  matchGeneralCacheEntry,
  type CachedGeneralAnswer,
  type CacheMatchResult,
  type GeneralCacheKey
} from '@shared/general-answer-cache'
import type { GeneralAnswerCacheStats } from '@shared/general-answer-cache-settings'
import { atomicSavedWrite } from '../../infra/storage/atomic-saved-write'
import { createSealedScopedStore, type SealedScope } from '../../infra/storage/sealed-scoped-store'
import { ownerPartitionScope } from '../../lifecycle/owner-partition-scope'

const EntrySchema = z.object({
  exactKey: z.string().min(1).max(512),
  scopeKey: z.string().min(1).max(128),
  canonicalPrompt: z.string().min(1).max(400),
  contentTokens: z.array(z.string().max(80)).max(80),
  lockedTokens: z.array(z.string().max(80)).max(80),
  numbers: z.array(z.string().max(40)).max(32),
  quoted: z.array(z.string().max(80)).max(16),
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
  lookup(key: GeneralCacheKey, scope?: SealedScope): Promise<CacheMatchResult | null>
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
  return Buffer.byteLength(e.answer, 'utf8') + Buffer.byteLength(e.exactKey, 'utf8') + 256
}

function pruneEntries(
  entries: CachedGeneralAnswer[],
  nowMs: number,
  ttlMs: number,
  maxEntries: number,
  maxBytes: number
): CachedGeneralAnswer[] {
  const live = entries
    .filter((e) => nowMs - e.createdAt <= ttlMs)
    .sort((a, b) => a.lastHitAt - b.lastHitAt)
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

  return {
    dropMemory() {
      hotScopeTag = null
      hotDoc = null
    },

    async lookup(key, explicitScope) {
      const scope = resolveScope(explicitScope)
      if (!scope) return null
      const doc = await ensureLoaded(scope)
      if (!doc || doc.entries.length === 0) return null

      const nowMs = now()
      const hit = matchGeneralCacheEntry(key, doc.entries, nowMs, ttlMs)
      if (!hit) return null

      const savedTotal = hit.entry.savedInputTokens + hit.entry.savedOutputTokens
      const updatedEntry: CachedGeneralAnswer = {
        ...hit.entry,
        lastHitAt: nowMs,
        hitCount: hit.entry.hitCount + 1
      }
      const nextEntries = [
        ...doc.entries.filter((e) => e.exactKey !== hit.entry.exactKey),
        updatedEntry
      ]
      const nextDoc: Doc = {
        ...doc,
        totalHits: doc.totalHits + 1,
        estimatedTokensSaved: doc.estimatedTokensSaved + savedTotal,
        entries: pruneEntries(nextEntries, nowMs, ttlMs, maxEntries, maxBytes)
      }
      hotScopeTag = scopeTag(scope)
      hotDoc = nextDoc
      // Persist hit stats & LRU bump asynchronously so the hit path stays sub-millisecond.
      void core
        .transact(
          () => ({ commit: true, doc: nextDoc, value: true }),
          scope
        )
        .catch(() => {})
      return { ...hit, entry: updatedEntry }
    },

    async put(key, answer, tokens, explicitScope) {
      const scope = resolveScope(explicitScope)
      if (!scope) return false
      const nowMs = now()
      const nextEntry: CachedGeneralAnswer = {
        ...key,
        answer,
        savedInputTokens: Math.max(0, Math.round(tokens.inputTokens)),
        savedOutputTokens: Math.max(0, Math.round(tokens.outputTokens)),
        createdAt: nowMs,
        lastHitAt: nowMs,
        hitCount: 0,
        answeredBy: tokens.answeredBy
      }
      if (entryBytes(nextEntry) > maxBytes) return false

      const res = await core.transact((doc) => {
        const merged = [
          ...doc.entries.filter((e) => e.exactKey !== key.exactKey),
          nextEntry
        ]
        const pruned = pruneEntries(merged, nowMs, ttlMs, maxEntries, maxBytes)
        const nextDoc: Doc = { ...doc, entries: pruned }
        return { commit: true, doc: nextDoc, value: nextDoc }
      }, scope)
      if (!res.ok) return false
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
  return createGeneralAnswerCacheStore({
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
