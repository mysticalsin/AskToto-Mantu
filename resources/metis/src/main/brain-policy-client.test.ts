import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHmac } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({ app: { getPath: () => '/unused-in-tests' } }))
vi.mock('./license', () => ({ getDurableMachineId: () => 'machine-test-0001' }))
const auditLogMock = vi.fn()
vi.mock('./logger', () => ({
  mainLog: { warn: () => {}, info: () => {}, error: () => {} },
  auditLog: (...args: unknown[]) => auditLogMock(...args)
}))

/** Holds the NEXT signature check until the test releases it, so a credential change can land inside that await. */
const verifyGate = vi.hoisted(() => {
  const g = {
    next: null as null | { release: Promise<void>; reached: () => void },
    hold(): { release: () => void; reached: Promise<void> } {
      let release!: () => void
      let reached!: () => void
      const releasePromise = new Promise<void>((r) => (release = r))
      const reachedPromise = new Promise<void>((r) => (reached = r))
      g.next = { release: releasePromise, reached }
      return { release, reached: reachedPromise }
    }
  }
  return g
})
vi.mock('@shared/brain-policy', async (importOriginal) => {
  const real = await importOriginal<typeof import('@shared/brain-policy')>()
  return {
    ...real,
    verifyBrainPolicyPayload: async (secret: string, payload: string, signature: string) => {
      const gate = verifyGate.next
      verifyGate.next = null
      if (gate) {
        gate.reached()
        await gate.release
      }
      return real.verifyBrainPolicyPayload(secret, payload, signature)
    }
  }
})

import {
  DEFAULT_BRAIN_POLICY_BODY,
  SAFEST_BRAIN_POLICY_BODY,
  brainPolicyOverride,
  canonicalBrainPolicyPayload,
  canonicalUnmanagedBrainPolicyPayload,
  type BrainPolicyDocument
} from '@shared/brain-policy'
import { resolveBrainRetentionPolicy } from '@shared/brain-retention-policy'
import {
  adminBrainPolicyStatus,
  effectiveAdminBrainPolicy,
  primeBrainPolicy,
  refreshBrainPolicy,
  resetBrainPolicyStateForTests,
  setBrainPolicyChangeListener,
  setBrainPolicyDirForTests,
  setBrainPolicyFetchForTests
} from './brain-policy-client'

const MANAGED = { operatorUrl: 'https://operator.test', operatorIngestSecret: 'shared-secret' }
const UNMANAGED = {}
const NOW = 1_725_000_000_000

const doc = (over: Partial<BrainPolicyDocument> = {}): BrainPolicyDocument => ({
  ...DEFAULT_BRAIN_POLICY_BODY,
  version: NOW,
  updatedAt: NOW,
  updatedBy: 'owner@example.test',
  ...over
})
const sign = (payload: string, secret = 'shared-secret'): string =>
  createHmac('sha256', secret).update(payload).digest('hex')
const signed = (d: BrainPolicyDocument, secret = 'shared-secret') => ({
  ok: true,
  policy: d,
  signature: sign(canonicalBrainPolicyPayload(d), secret)
})
const unmanaged = (issuedAt: number, secret = 'shared-secret') => ({
  ok: true,
  policy: null,
  issuedAt,
  signature: sign(canonicalUnmanagedBrainPolicyPayload(issuedAt), secret)
})
const reply = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brain-policy-client-'))
  setBrainPolicyDirForTests(dir)
  resetBrainPolicyStateForTests()
  auditLogMock.mockClear()
  verifyGate.next = null
})
afterEach(() => {
  setBrainPolicyFetchForTests(null)
  setBrainPolicyDirForTests(null)
  rmSync(dir, { recursive: true, force: true })
})

describe('fail closed', () => {
  it('a seat with no Operator credential is not managed: the plan defaults apply', () => {
    expect(effectiveAdminBrainPolicy(UNMANAGED)).toBeNull()
    expect(adminBrainPolicyStatus(UNMANAGED)).toEqual({ body: null, verified: true })
  })

  it('a managed seat with nothing verified yet gets the safest policy: no ingest, no recruiting, no second pass, no coaching', () => {
    expect(effectiveAdminBrainPolicy(MANAGED)).toBe(SAFEST_BRAIN_POLICY_BODY)
    expect(adminBrainPolicyStatus(MANAGED).verified).toBe(false)
    const p = resolveBrainRetentionPolicy(undefined, brainPolicyOverride(SAFEST_BRAIN_POLICY_BODY))
    expect(p).toMatchObject({ enabled: false, employment: 'exclude', opportunityPass: false, coaching: false })
  })

  it.each([
    ['a network error', async () => Promise.reject(new Error('offline'))],
    ['a server error', async () => reply({ ok: false }, 500)],
    ['an unauthorised reply', async () => reply({ ok: false }, 401)],
    ['not JSON', async () => new Response('<html>', { status: 200 })]
  ])('stays closed after %s', async (_label, fetchImpl) => {
    setBrainPolicyFetchForTests(fetchImpl as typeof fetch)
    const r = await refreshBrainPolicy(MANAGED)
    expect(r.ok).toBe(false)
    expect(effectiveAdminBrainPolicy(MANAGED)).toBe(SAFEST_BRAIN_POLICY_BODY)
  })

  it('rejects a tampered, wrongly signed or schema-invalid policy, audits it, and stays closed', async () => {
    const tampered = signed(doc({ brainRetentionMonths: 6 }))
    tampered.policy.brainRetentionMonths = 24
    for (const body of [
      tampered,
      signed(doc(), 'other-secret'),
      { ok: true, policy: { enabled: true }, signature: 'x'.repeat(40) }
    ]) {
      setBrainPolicyFetchForTests(async () => reply(body))
      await refreshBrainPolicy(MANAGED)
      expect(effectiveAdminBrainPolicy(MANAGED)).toBe(SAFEST_BRAIN_POLICY_BODY)
    }
    expect(auditLogMock.mock.calls.map((c) => (c[1] as { reason: string }).reason).sort()).toEqual([
      'schema',
      'signature',
      'signature'
    ])
  })

  it('refuses a document that loosens (confidential override) even when correctly signed', async () => {
    const bad = signed(doc({ confidential: 'include' as 'exclude' }))
    setBrainPolicyFetchForTests(async () => reply(bad))
    await refreshBrainPolicy(MANAGED)
    expect(effectiveAdminBrainPolicy(MANAGED)).toBe(SAFEST_BRAIN_POLICY_BODY)
  })

  it('a forged "not managed" reply cannot open a closed seat', async () => {
    setBrainPolicyFetchForTests(async () => reply(unmanaged(NOW, 'attacker-secret')))
    await refreshBrainPolicy(MANAGED)
    expect(effectiveAdminBrainPolicy(MANAGED)).toBe(SAFEST_BRAIN_POLICY_BODY)
  })
})

describe('verified policy', () => {
  it('applies a correctly signed policy, notifies the listener once, and caches it for an offline relaunch', async () => {
    const listener = vi.fn()
    setBrainPolicyChangeListener(listener)
    setBrainPolicyFetchForTests(async () => reply(signed(doc({ employment: 'exclude', brainRetentionMonths: 6 }))))
    expect(await refreshBrainPolicy(MANAGED)).toEqual({ ok: true, changed: true })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(effectiveAdminBrainPolicy(MANAGED)).toMatchObject({ employment: 'exclude', brainRetentionMonths: 6 })
    expect(adminBrainPolicyStatus(MANAGED).verified).toBe(true)
    // same policy again: no change, no notification
    expect(await refreshBrainPolicy(MANAGED)).toEqual({ ok: true, changed: false })
    expect(listener).toHaveBeenCalledTimes(1)
    // relaunch offline: the cache is re-verified against the current secret
    resetBrainPolicyStateForTests()
    expect(effectiveAdminBrainPolicy(MANAGED)).toBe(SAFEST_BRAIN_POLICY_BODY)
    await primeBrainPolicy(MANAGED)
    expect(effectiveAdminBrainPolicy(MANAGED)).toMatchObject({ employment: 'exclude', brainRetentionMonths: 6 })
  })

  it('a rotated credential invalidates the cache and a tampered cache file is not trusted', async () => {
    setBrainPolicyFetchForTests(async () => reply(signed(doc({ coaching: false }))))
    await refreshBrainPolicy(MANAGED)
    resetBrainPolicyStateForTests()
    await primeBrainPolicy({ ...MANAGED, operatorIngestSecret: 'rotated' })
    expect(effectiveAdminBrainPolicy({ ...MANAGED, operatorIngestSecret: 'rotated' })).toBe(SAFEST_BRAIN_POLICY_BODY)
    resetBrainPolicyStateForTests()
    const file = join(dir, 'brain-policy-cache.json')
    const cached = JSON.parse(readFileSync(file, 'utf8'))
    cached.policy.coaching = true
    writeFileSync(file, JSON.stringify(cached))
    await primeBrainPolicy(MANAGED)
    expect(effectiveAdminBrainPolicy(MANAGED)).toBe(SAFEST_BRAIN_POLICY_BODY)
  })

  it('never rolls back to an older signed policy, and an older "not managed" proof cannot clear a newer policy', async () => {
    setBrainPolicyFetchForTests(async () =>
      reply(signed(doc({ version: NOW + 10, updatedAt: NOW + 10, brainRetentionMonths: 3 })))
    )
    await refreshBrainPolicy(MANAGED)
    setBrainPolicyFetchForTests(async () => reply(signed(doc({ version: NOW, brainRetentionMonths: 24 }))))
    await refreshBrainPolicy(MANAGED)
    expect(effectiveAdminBrainPolicy(MANAGED)).toMatchObject({ brainRetentionMonths: 3 })
    expect(auditLogMock).toHaveBeenCalledWith('operator.brain_policy.rejected', { reason: 'rollback' })
    setBrainPolicyFetchForTests(async () => reply(unmanaged(NOW + 5)))
    await refreshBrainPolicy(MANAGED)
    expect(effectiveAdminBrainPolicy(MANAGED)).toMatchObject({ brainRetentionMonths: 3 })
    // a newer signed "not managed" does clear it
    setBrainPolicyFetchForTests(async () => reply(unmanaged(NOW + 20)))
    await refreshBrainPolicy(MANAGED)
    expect(effectiveAdminBrainPolicy(MANAGED)).toBeNull()
    expect(adminBrainPolicyStatus(MANAGED)).toEqual({ body: null, verified: true })
  })

  it('a signed "not managed" reply opens a closed seat to the plan defaults', async () => {
    setBrainPolicyFetchForTests(async () => reply(unmanaged(NOW)))
    await refreshBrainPolicy(MANAGED)
    expect(effectiveAdminBrainPolicy(MANAGED)).toBeNull()
  })

  it('a managed policy never loosens anything: the merged result stays within the plan limits', async () => {
    setBrainPolicyFetchForTests(async () => reply(signed(doc())))
    await refreshBrainPolicy(MANAGED)
    const p = resolveBrainRetentionPolicy(
      { brainRetentionMonths: 6 },
      brainPolicyOverride(effectiveAdminBrainPolicy(MANAGED)!)
    )
    expect(p.brainRetentionMonths).toBe(6)
    expect(p.confidential).toBe('exclude')
  })
})

describe('credential change while a request is in flight', () => {
  const ROTATED = { ...MANAGED, operatorIngestSecret: 'rotated' }

  it("a reply for the old credential that lands after the new one loaded does not reset the new credential's state", async () => {
    let releaseA!: (r: Response) => void
    const aReply = new Promise<Response>((r) => (releaseA = r))
    let fetchEntered!: () => void
    const aInFetch = new Promise<void>((r) => (fetchEntered = r))
    setBrainPolicyFetchForTests(() => {
      fetchEntered()
      return aReply
    })
    const a = refreshBrainPolicy(MANAGED)
    await aInFetch // A is now waiting on its fetch, past loadFromDisk
    setBrainPolicyFetchForTests(async () => reply(signed(doc({ brainRetentionMonths: 3 }), 'rotated')))
    await refreshBrainPolicy(ROTATED)
    expect(effectiveAdminBrainPolicy(ROTATED)).toMatchObject({ brainRetentionMonths: 3 })
    releaseA(reply(unmanaged(NOW)))
    await a
    expect(effectiveAdminBrainPolicy(ROTATED)).toMatchObject({ brainRetentionMonths: 3 })
    expect(effectiveAdminBrainPolicy(MANAGED)).toBe(SAFEST_BRAIN_POLICY_BODY)
    expect(JSON.parse(readFileSync(join(dir, 'brain-policy-cache.json'), 'utf8')).policy).toMatchObject({
      brainRetentionMonths: 3
    })
  })

  it("an old-credential 'not managed' proof verified after the new credential loaded cannot open the new seat or poison its rollback check", async () => {
    let current: unknown = unmanaged(NOW)
    let calls = 0
    let releaseB!: () => void
    const bMayFetch = new Promise<void>((r) => (releaseB = r))
    setBrainPolicyFetchForTests(async () => {
      if (++calls > 1) await bMayFetch // B's reply is held back so A finishes its write first
      return reply(current)
    })
    const gate = verifyGate.hold()
    const a = refreshBrainPolicy(MANAGED)
    await gate.reached // A's fetch is parsed; A is inside the signature check
    current = signed(doc({ version: NOW - 10, updatedAt: NOW - 10, brainRetentionMonths: 3 }), 'rotated')
    const b = refreshBrainPolicy(ROTATED) // synchronously: loadedFor and heldScope are now the rotated scope
    gate.release()
    await a
    releaseB()
    await b
    expect(effectiveAdminBrainPolicy(ROTATED)).toMatchObject({ brainRetentionMonths: 3 })
    expect(auditLogMock).not.toHaveBeenCalledWith('operator.brain_policy.rejected', { reason: 'rollback' })
    expect(effectiveAdminBrainPolicy(MANAGED)).toBe(SAFEST_BRAIN_POLICY_BODY)
  })

  it('a cached document for the old credential verified after the new credential loaded is not held for the new one', async () => {
    setBrainPolicyFetchForTests(async () => reply(signed(doc({ coaching: false }))))
    await refreshBrainPolicy(MANAGED) // cache file now holds the shared-secret document
    resetBrainPolicyStateForTests()
    const gate = verifyGate.hold()
    const a = primeBrainPolicy(MANAGED)
    await gate.reached // A read its cache entry and is inside the signature check
    const b = primeBrainPolicy(ROTATED)
    gate.release()
    await a
    await b
    expect(effectiveAdminBrainPolicy(ROTATED)).toBe(SAFEST_BRAIN_POLICY_BODY)
    expect(adminBrainPolicyStatus(ROTATED).verified).toBe(false)
  })
})
