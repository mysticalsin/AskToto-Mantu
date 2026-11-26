import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { metisKeyId } from '@shared/metis-identity-token'
import type { IdentityConfig } from './auth-identity-config'
import {
  VibeAppsSignInRefused,
  clearEnrollmentHandOff,
  keepEnrollmentHandOff,
  runVibeAppsSignIn,
  takeEnrollmentHandOff,
  type VibeAppsSignInDeps
} from './auth-vibeapps'

const TENANT = '00000000-0000-4000-8000-00000000c0de'
const { privateKey } = generateKeyPairSync('ed25519')
const PUBLIC = createPublicKey(privateKey).export({ format: 'jwk' }).x as string
const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')

const cfg: IdentityConfig = {
  url: 'https://vibeapps.example.test/run/metis/',
  publicKeys: [PUBLIC],
  issuer: 'metis-identity/metis',
  tenantId: TENANT,
  allowedDomain: 'example.test',
  allowUnverified: false
}

async function mint(challenge: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const claims = {
    iss: 'metis-identity/metis',
    aud: 'metis-desktop',
    sub: 'user-1',
    email: 'sam.lee@example.test',
    name: 'Sam Lee',
    tid: TENANT,
    trust: 'proxy',
    pkce: challenge,
    iat: now - 5,
    exp: now + 3600,
    jti: 'jti-1',
    ...overrides
  }
  const kid = await metisKeyId(Buffer.from(PUBLIC, 'base64url'))
  const input = `${b64({ alg: 'EdDSA', typ: 'JWT', kid })}.${b64(claims)}`
  return `${input}.${sign(null, Buffer.from(input), privateKey).toString('base64url')}`
}

function post(port: number, form: Record<string, string>, path = '/callback'): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString()
  })
}

/** Deps whose openExternal hands the start URL's parameters to `browser`, standing in for the identity service. */
function deps(
  browser: (q: { state: string; challenge: string; port: number }) => Promise<void>,
  extra: Partial<VibeAppsSignInDeps> = {}
): VibeAppsSignInDeps {
  return {
    openExternal: async (url) => {
      const u = new URL(url)
      expect(u.origin + u.pathname).toBe('https://vibeapps.example.test/run/metis/auth/desktop/start')
      const q = {
        state: u.searchParams.get('state')!,
        challenge: u.searchParams.get('challenge')!,
        port: Number(u.searchParams.get('port'))
      }
      setTimeout(() => void browser(q), 0)
    },
    armCancel: () => true,
    cancelError: () => new Error('cancelled'),
    timeoutMs: 5_000,
    ...extra
  }
}

describe('runVibeAppsSignIn', () => {
  it('accepts the identity service callback and returns the verified claims and enrolment hand-off', async () => {
    const result = await runVibeAppsSignIn(
      cfg,
      deps(async (q) => {
        const res = await post(q.port, { state: q.state, token: await mint(q.challenge), enrollment: 'enrol-token' })
        expect(res.status).toBe(200)
      })
    )
    expect(result.claims).toMatchObject({ email: 'sam.lee@example.test', tid: TENANT, trust: 'proxy', name: 'Sam Lee' })
    expect(result.enrollment?.token).toBe('enrol-token')
    expect(result.enrollment?.pkceVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('ignores stray requests and a wrong state, and keeps waiting for the real callback', async () => {
    let mismatches = 0
    const result = await runVibeAppsSignIn(
      cfg,
      deps(
        async (q) => {
          expect((await fetch(`http://127.0.0.1:${q.port}/favicon.ico`)).status).toBe(404)
          expect((await fetch(`http://127.0.0.1:${q.port}/callback`)).status).toBe(404)
          const wrong = await post(q.port, { state: 'wrong-state-0123456789', token: await mint(q.challenge) })
          expect(wrong.status).toBe(400)
          expect((await post(q.port, { state: q.state, token: 'x' }, '/elsewhere')).status).toBe(404)
          await post(q.port, { state: q.state, token: await mint(q.challenge) })
        },
        { onStateMismatch: () => mismatches++ }
      )
    )
    expect(result.claims.email).toBe('sam.lee@example.test')
    expect(result.enrollment).toBeNull()
    expect(mismatches).toBe(1)
  })

  it('refuses a token bound to another sign-in (a token posted by someone who started their own flow)', async () => {
    await expect(
      runVibeAppsSignIn(
        cfg,
        deps(async (q) => {
          await post(q.port, { state: q.state, token: await mint('A'.repeat(43)) })
        })
      )
    ).rejects.toMatchObject({ name: 'VibeAppsSignInRefused', code: 'binding' })
  })

  it('refuses a degraded-mode token unless the config allows it', async () => {
    const run = (c: IdentityConfig) =>
      runVibeAppsSignIn(
        c,
        deps(async (q) => {
          await post(q.port, { state: q.state, token: await mint(q.challenge, { trust: 'unverified' }) })
        })
      )
    await expect(run(cfg)).rejects.toBeInstanceOf(VibeAppsSignInRefused)
    expect((await run({ ...cfg, allowUnverified: true })).claims.trust).toBe('unverified')
  })

  it('refuses an account outside the allowed domain', async () => {
    await expect(
      runVibeAppsSignIn(
        cfg,
        deps(async (q) => {
          await post(q.port, { state: q.state, token: await mint(q.challenge, { email: 'sam@elsewhere.test' }) })
        })
      )
    ).rejects.toMatchObject({ code: 'domain' })
  })

  it('ends on timeout, on cancel, and when the browser cannot be opened', async () => {
    await expect(runVibeAppsSignIn(cfg, deps(async () => {}, { timeoutMs: 50 }))).rejects.toThrow('Sign-in timed out.')

    let cancel: () => void = () => {}
    const pending = runVibeAppsSignIn(
      cfg,
      deps(async () => cancel(), {
        armCancel: (fn) => {
          cancel = fn
          return true
        }
      })
    )
    await expect(pending).rejects.toThrow('cancelled')

    await expect(runVibeAppsSignIn(cfg, deps(async () => {}, { armCancel: () => false }))).rejects.toThrow('cancelled')

    await expect(
      runVibeAppsSignIn(cfg, {
        ...deps(async () => {}),
        openExternal: async () => {
          throw new Error('no browser')
        }
      })
    ).rejects.toThrow('no browser')
  })
})

describe('enrolment hand-off', () => {
  it('gives the token once, to the same account, while fresh', () => {
    keepEnrollmentHandOff({ token: 't', pkceVerifier: 'v' }, 'sam@example.test', 1_000)
    expect(takeEnrollmentHandOff('other@example.test', 2_000)).toBeNull()
    expect(takeEnrollmentHandOff('sam@example.test', 2_000)).toBeNull() // a mismatch drops it

    keepEnrollmentHandOff({ token: 't', pkceVerifier: 'v' }, 'sam@example.test', 1_000)
    expect(takeEnrollmentHandOff('Sam@Example.test', 2_000)).toEqual({ token: 't', pkceVerifier: 'v' })
    expect(takeEnrollmentHandOff('sam@example.test', 2_000)).toBeNull()

    keepEnrollmentHandOff({ token: 't', pkceVerifier: 'v' }, 'sam@example.test', 1_000)
    expect(takeEnrollmentHandOff('sam@example.test', 1_000 + 9 * 60 * 1000 + 1)).toBeNull()

    keepEnrollmentHandOff({ token: 't', pkceVerifier: 'v' }, 'sam@example.test', 1_000)
    clearEnrollmentHandOff()
    expect(takeEnrollmentHandOff('sam@example.test', 2_000)).toBeNull()
  })
})
