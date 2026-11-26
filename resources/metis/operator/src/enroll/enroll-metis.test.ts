import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { metisKeyId, pkceChallenge } from '../../../src/shared/metis-identity-token'
import { sha256Hex } from '../crypto'
import { memoryStore, type OperatorStore } from '../store'
import { TEST_INGEST_SECRET } from '../test-fixtures'
import { baseEnv, call, DEVICE, DEVICE_2, enrollRequest, NOW, ssoKit, TENANT } from './enroll-test-kit'

const NOW_SEC = NOW / 1000
const VERIFIER = 'a-pkce-verifier-that-is-long-enough-0123456789'
const { privateKey } = generateKeyPairSync('ed25519')
const PUBLIC = createPublicKey(privateKey).export({ format: 'jwk' }).x as string
const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')

let counter = 0
async function mintMetis(overrides: Record<string, unknown> = {}): Promise<string> {
  counter += 1
  const kid = await metisKeyId(Buffer.from(PUBLIC, 'base64url'))
  const claims = {
    iss: 'metis-identity/metis',
    aud: 'metis-operator',
    sub: 'vibeapps-user-1',
    email: 'sam.lee@example.test',
    name: 'Sam Lee',
    tid: TENANT,
    trust: 'proxy',
    pkce: await pkceChallenge(VERIFIER),
    iat: NOW_SEC - 30,
    exp: NOW_SEC + 570,
    jti: `jti-${counter}`,
    ...overrides
  }
  const input = `${b64({ alg: 'EdDSA', typ: 'JWT', kid })}.${b64(claims)}`
  return `${input}.${sign(null, Buffer.from(input), privateKey).toString('base64url')}`
}

const metisEnv = (overrides: Partial<ReturnType<typeof baseEnv>> = {}) =>
  baseEnv({ ENROLL_METIS_PUBLIC_KEYS: PUBLIC, ENROLL_METIS_ISSUERS: 'metis-identity/metis', ...overrides })

let store: OperatorStore
beforeEach(() => {
  store = memoryStore()
})

async function enroll(
  idToken: string,
  o: { env?: ReturnType<typeof baseEnv>; device?: string; pkceVerifier?: string | null } = {}
): Promise<Response> {
  const pkceVerifier = o.pkceVerifier === undefined ? VERIFIER : o.pkceVerifier
  const kit = ssoKit()
  return call(
    store,
    await enrollRequest({
      key: idToken,
      body: {
        method: 'sso',
        idToken,
        ...(pkceVerifier === null ? {} : { pkceVerifier }),
        appVersion: '2.12.0',
        os: 'darwin'
      },
      device: o.device,
      ts: NOW
    }),
    o.env ?? metisEnv(),
    { entraFetch: kit.fetchImpl, entraJwksCache: kit.cache },
    NOW
  )
}

describe('method sso with a Métis enrolment token (VibeApps sign-in)', () => {
  it('mints an SSO licence and keeps only a salted hash of the VibeApps user id', async () => {
    const res = await enroll(await mintMetis())
    expect(res.status).toBe(200)
    const out = (await res.json()) as { origin: string; jti: string }
    expect(out.origin).toBe('sso')
    expect(await store.getIssuedLicense(out.jti)).toMatchObject({
      origin: 'sso-enroll',
      member: 'sam.lee@example.test'
    })
    const [row] = await store.listEnrollments({ deviceId: DEVICE })
    expect(row).toMatchObject({ method: 'sso', sso_email: 'sam.lee@example.test' })
    expect(row.sso_oid_hash).toBe(await sha256Hex(`vibeapps-user-1${TEST_INGEST_SECRET}`))
  })

  it('refuses a replayed enrolment token', async () => {
    const token = await mintMetis()
    expect((await enroll(token)).status).toBe(200)
    const replay = await enroll(token, { device: DEVICE_2 })
    expect(replay.status).toBe(401)
    expect(((await replay.json()) as { code: string }).code).toBe('sso-replay')
  })

  it('refuses an enrolment token without the PKCE verifier of its sign-in', async () => {
    for (const pkceVerifier of [null, 'another-verifier-0123456789-0123456789']) {
      const res = await enroll(await mintMetis(), { pkceVerifier })
      expect(res.status).toBe(401)
      expect(((await res.json()) as { code: string }).code).toBe('sso-invalid')
    }
    expect(await store.listIssuedLicenses()).toEqual([])
  })

  it('answers enroll-unconfigured when a Métis secret is malformed, instead of falling back to Entra', async () => {
    const res = await enroll(await mintMetis(), { env: metisEnv({ ENROLL_METIS_PUBLIC_KEYS: 'not-a-key' }) })
    expect(res.status).toBe(503)
    expect(((await res.json()) as { code: string }).code).toBe('enroll-unconfigured')
  })

  it('refuses a degraded-mode token unless its issuer is named in ENROLL_METIS_ALLOW_UNVERIFIED', async () => {
    const strict = await enroll(await mintMetis({ trust: 'unverified' }))
    expect(strict.status).toBe(401)
    expect(((await strict.json()) as { code: string }).code).toBe('sso-invalid')
    const allowed = await enroll(await mintMetis({ trust: 'unverified' }), {
      env: metisEnv({ ENROLL_METIS_ALLOW_UNVERIFIED: 'metis-identity/metis' })
    })
    expect(allowed.status).toBe(200)
  })

  it('works with only the Métis secrets set, and still answers unconfigured with neither', async () => {
    const onlyMetis = metisEnv({ ENROLL_SSO_CLIENT_IDS: undefined })
    expect((await enroll(await mintMetis(), { env: onlyMetis })).status).toBe(200)
    const neither = baseEnv({ ENROLL_SSO_CLIENT_IDS: undefined })
    const res = await enroll(await mintMetis(), { env: neither })
    expect(res.status).toBe(503)
    expect(((await res.json()) as { code: string }).code).toBe('enroll-unconfigured')
  })

  it('refuses a Métis token when only the Entra secrets are set', async () => {
    const res = await enroll(await mintMetis(), { env: baseEnv() })
    expect(res.status).toBe(401)
    expect(((await res.json()) as { code: string }).code).toBe('sso-invalid')
  })
})
