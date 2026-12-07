/**
 * Operator brain policy client (enterprise plan S4): `GET /v1/brain-policy`, verify, cache, apply.
 *
 * It reuses the fleet model policy's trust chain unchanged: the same device credential signs the request, the same
 * secret verifies the reply (src/shared/brain-policy.ts), and a tampered, unsigned or schema-invalid reply is audited
 * and never applied. Two rules keep it from ever loosening anything:
 *   - rollback: a signed document older than the one already held is ignored, and a signed "not managed" reply only
 *     clears a held policy when it was issued after that policy;
 *   - fail closed: a MANAGED seat (it holds an Operator credential) with no verified answer for the current
 *     credential runs on SAFEST_BRAIN_POLICY_BODY (no new ingest, no recruiting, no second pass, no coaching).
 *     A seat with no Operator credential is not managed and keeps the plan defaults.
 * The last verified document (or the last signed "not managed" proof) is cached on disk and re-verified against the
 * current credential on load, so a rotated credential invalidates a stale cache instead of trusting it.
 * A reply or a cache entry that finishes verifying after another credential became current is dropped, never held or
 * cached.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { resolveOperatorBaseUrl } from '@shared/operator'
import {
  SAFEST_BRAIN_POLICY_BODY,
  SignedBrainPolicySchema,
  SignedUnmanagedBrainPolicySchema,
  canonicalBrainPolicyPayload,
  canonicalUnmanagedBrainPolicyPayload,
  verifyBrainPolicyPayload,
  type BrainPolicyBody,
  type BrainPolicyDocument
} from '@shared/brain-policy'
import { getDurableMachineId } from './license'
import { auditLog, mainLog } from './logger'
import { hashOperatorId, operatorHmacHeaders } from './operator-hmac-sign'
import { operatorManagedCredential } from './operator-seat'
import type { ModelPolicyClientSettings } from './model-policy-client'
import { lateBoundFetch } from './net/late-fetch'

const CACHE_FILE = 'brain-policy-cache.json'
const MAX_RESPONSE_BYTES = 16 * 1024

interface CacheFile {
  scope: string
  policy?: BrainPolicyDocument
  signature?: string
  unmanaged?: { issuedAt: number; signature: string }
}

/** What the device currently knows for its current credential. `unknown` is the only state that fails closed. */
type Held =
  | { kind: 'policy'; policy: BrainPolicyDocument }
  | { kind: 'unmanaged'; issuedAt: number }
  | { kind: 'unknown' }

let held: Held = { kind: 'unknown' }
let heldScope: string | null = null
let loadedFor: string | null = null
let fetchImpl: typeof fetch = lateBoundFetch
let changeListener: (() => void) | null = null
let dirOverride: string | null = null

export function setBrainPolicyFetchForTests(fn: typeof fetch | null): void {
  fetchImpl = fn ?? lateBoundFetch
}
/** Called (not awaited) after a refresh changed the effective admin policy. Main installs one: brain-governance. */
export function setBrainPolicyChangeListener(listener: (() => void) | null): void {
  changeListener = listener
}
export function setBrainPolicyDirForTests(dir: string | null): void {
  dirOverride = dir
}
export function resetBrainPolicyStateForTests(): void {
  held = { kind: 'unknown' }
  heldScope = null
  loadedFor = null
  changeListener = null
}

const cachePath = (): string => join(dirOverride ?? app.getPath('userData'), CACHE_FILE)

function scopeKey(settings: ModelPolicyClientSettings, secret: string): string {
  return createHash('sha256')
    .update(`${resolveOperatorBaseUrl(settings)}\0${createHash('sha256').update(secret, 'utf8').digest('hex')}`, 'utf8')
    .digest('hex')
}

async function writeCache(file: CacheFile): Promise<void> {
  try {
    await mkdir(dirname(cachePath()), { recursive: true })
    await writeFile(cachePath(), JSON.stringify(file), 'utf8')
  } catch (e) {
    mainLog.warn('[brain-policy] failed to write disk cache:', e)
  }
}

async function loadFromDisk(secret: string, scope: string): Promise<void> {
  if (loadedFor === scope) return
  loadedFor = scope
  if (heldScope !== scope) {
    held = { kind: 'unknown' }
    heldScope = scope
  }
  if (held.kind !== 'unknown') return
  try {
    const raw = JSON.parse(await readFile(cachePath(), 'utf8').catch(() => 'null')) as CacheFile | null
    if (!raw) return
    // The credential changed while the read was in flight: this entry belongs to the old one.
    if (raw.scope !== scope || heldScope !== scope) return
    if (raw.policy) {
      const parsed = SignedBrainPolicySchema.safeParse({ policy: raw.policy, signature: raw.signature })
      if (
        parsed.success &&
        (await verifyBrainPolicyPayload(
          secret,
          canonicalBrainPolicyPayload(parsed.data.policy),
          parsed.data.signature
        )) &&
        heldScope === scope
      )
        held = { kind: 'policy', policy: parsed.data.policy }
    } else if (raw.unmanaged) {
      const u = SignedUnmanagedBrainPolicySchema.safeParse(raw.unmanaged)
      if (
        u.success &&
        (await verifyBrainPolicyPayload(
          secret,
          canonicalUnmanagedBrainPolicyPayload(u.data.issuedAt),
          u.data.signature
        )) &&
        heldScope === scope
      )
        held = { kind: 'unmanaged', issuedAt: u.data.issuedAt }
    }
  } catch (e) {
    mainLog.warn('[brain-policy] failed to read disk cache:', e)
  }
}

/** The admin body the brain must obey right now, or `null` when this seat is not managed (plan defaults). */
export function effectiveAdminBrainPolicy(settings: ModelPolicyClientSettings): BrainPolicyBody | null {
  const secret = operatorManagedCredential(settings)
  if (!secret) return null
  if (heldScope !== scopeKey(settings, secret)) return SAFEST_BRAIN_POLICY_BODY
  if (held.kind === 'policy') return held.policy
  return held.kind === 'unmanaged' ? null : SAFEST_BRAIN_POLICY_BODY
}

/** `verified` is false only for a managed seat that cannot show a verified answer yet (the fail-closed state). */
export function adminBrainPolicyStatus(settings: ModelPolicyClientSettings): {
  body: BrainPolicyBody | null
  verified: boolean
} {
  const body = effectiveAdminBrainPolicy(settings)
  return { body, verified: body !== SAFEST_BRAIN_POLICY_BODY }
}

/** Load the disk cache for the current credential (call once at start-up, before the first ingest decision). */
export async function primeBrainPolicy(settings: ModelPolicyClientSettings): Promise<void> {
  const secret = operatorManagedCredential(settings)
  if (secret) await loadFromDisk(secret, scopeKey(settings, secret))
  changeListener?.()
}

async function readBody(res: Response): Promise<string | null> {
  const declared = Number(res.headers.get('content-length'))
  if (Number.isSafeInteger(declared) && declared > MAX_RESPONSE_BYTES) {
    await res.body?.cancel().catch(() => undefined)
    return null
  }
  const text = await res.text().catch(() => null)
  return text !== null && text.length <= MAX_RESPONSE_BYTES ? text : null
}

/**
 * Fetch, verify and hold the policy. Resolves `ok: false` only for transport / HTTP / malformed-body failures the
 * caller should retry; `changed` is true when the effective admin body differs from before. Never throws.
 */
export async function refreshBrainPolicy(
  settings: ModelPolicyClientSettings
): Promise<{ changed: boolean; ok: boolean }> {
  const url = resolveOperatorBaseUrl(settings)
  const secret = operatorManagedCredential(settings)
  const machineId = getDurableMachineId()
  if (!url || !secret || !machineId) return { changed: false, ok: true }
  const scope = scopeKey(settings, secret)
  await loadFromDisk(secret, scope)
  const before = JSON.stringify(effectiveAdminBrainPolicy(settings))
  const done = (ok: boolean) => {
    const changed = JSON.stringify(effectiveAdminBrainPolicy(settings)) !== before
    if (changed) changeListener?.()
    return { ok, changed }
  }
  // Another credential loaded while this request was in flight: its reply must not touch what the current one holds
  // (and it changes nothing for the current one, so the listener stays quiet).
  const stale = (): { changed: boolean; ok: boolean } | null =>
    heldScope !== scope ? { changed: false, ok: true } : null
  let res: Response
  try {
    res = await fetchImpl(`${url}/v1/brain-policy`, {
      method: 'GET',
      headers: operatorHmacHeaders(secret, hashOperatorId(machineId), ''),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000)
    })
  } catch (e) {
    mainLog.warn('[brain-policy] fetch threw:', e)
    return done(false)
  }
  const text = res.ok ? await readBody(res) : (void res.body?.cancel().catch(() => undefined), null)
  if (text === null) {
    mainLog.warn(`[brain-policy] fetch failed: ${res.status}`)
    return done(false)
  }
  let body: { ok?: boolean; policy?: unknown; signature?: unknown; issuedAt?: unknown }
  try {
    body = JSON.parse(text)
  } catch {
    return done(false)
  }
  if (!body || typeof body !== 'object' || body.ok !== true) return done(true)
  const staleAfterFetch = stale()
  if (staleAfterFetch) return staleAfterFetch
  const heldVersion = held.kind === 'policy' ? held.policy.version : held.kind === 'unmanaged' ? held.issuedAt : -1
  if (body.policy === null) {
    const u = SignedUnmanagedBrainPolicySchema.safeParse({ issuedAt: body.issuedAt, signature: body.signature })
    if (
      !u.success ||
      !(await verifyBrainPolicyPayload(secret, canonicalUnmanagedBrainPolicyPayload(u.data.issuedAt), u.data.signature))
    ) {
      auditLog('operator.brain_policy.rejected', { reason: 'unmanaged-signature' })
      return done(true)
    }
    const staleAfterProof = stale()
    if (staleAfterProof) return staleAfterProof
    if (u.data.issuedAt <= heldVersion) return done(true) // a replayed older proof must not clear a newer policy
    held = { kind: 'unmanaged', issuedAt: u.data.issuedAt }
    await writeCache({ scope, unmanaged: u.data })
    return done(true)
  }
  const parsed = SignedBrainPolicySchema.safeParse({ policy: body.policy, signature: body.signature })
  if (!parsed.success) {
    auditLog('operator.brain_policy.rejected', { reason: 'schema' })
    return done(true)
  }
  if (
    !(await verifyBrainPolicyPayload(secret, canonicalBrainPolicyPayload(parsed.data.policy), parsed.data.signature))
  ) {
    auditLog('operator.brain_policy.rejected', { reason: 'signature' })
    return done(true)
  }
  const staleAfterSignature = stale()
  if (staleAfterSignature) return staleAfterSignature
  if (parsed.data.policy.version < heldVersion) {
    auditLog('operator.brain_policy.rejected', { reason: 'rollback' })
    return done(true)
  }
  held = { kind: 'policy', policy: parsed.data.policy }
  await writeCache({ scope, policy: parsed.data.policy, signature: parsed.data.signature })
  return done(true)
}
