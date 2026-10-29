import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hmacHex } from '../hmac'
import { purposeSecret } from '../purpose-keys'
import { TEST_INGEST_SECRET, TEST_ROOT_SECRET, testPurposeKey } from '../test-fixtures'
import { signSpeechInternal, verifySpeechInternal } from './internal-auth'

/** NEW-8: Worker -> speech Durable Object calls are signed with a purpose-derived key, never the fleet secret. */
const env = { OPERATOR_ROOT_SECRET: TEST_ROOT_SECRET, OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET }
const ts = '1725000000000'
const body = '{"operation":"stop-session"}'

describe('speech internal signature key (NEW-8)', () => {
  it('round-trips under the speech-internal purpose key', async () => {
    const sig = await signSpeechInternal(env, ts, body)
    expect(sig).toBe(await hmacHex(await testPurposeKey('speech-internal'), `${ts}\n${body}`))
    expect(await verifySpeechInternal(env, ts, body, sig!)).toBe(true)
  })

  it('refuses a signature made with the legacy fleet secret', async () => {
    const forged = await hmacHex(TEST_INGEST_SECRET, `${ts}\n${body}`)
    expect(await verifySpeechInternal(env, ts, body, forged)).toBe(false)
  })

  it('refuses a signature made with another purpose key', async () => {
    const other = await hmacHex((await purposeSecret(env, 'gateway-token'))!, `${ts}\n${body}`)
    expect(await verifySpeechInternal(env, ts, body, other)).toBe(false)
  })

  it('fails closed with no root secret, or a root equal to the fleet secret', async () => {
    expect(await signSpeechInternal({ OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET }, ts, body)).toBeNull()
    expect(
      await signSpeechInternal(
        { OPERATOR_ROOT_SECRET: TEST_INGEST_SECRET, OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET },
        ts,
        body
      )
    ).toBeNull()
    const legacy = await hmacHex(TEST_INGEST_SECRET, `${ts}\n${body}`)
    expect(await verifySpeechInternal({ OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET }, ts, body, legacy)).toBe(false)
  })

  it('none of the three internal call sites reads the fleet secret any more', () => {
    for (const file of ['routes/speech-session.ts', 'routes/speech-track.ts', 'speech/relay-session.ts']) {
      expect(readFileSync(join(__dirname, '..', file), 'utf8'), file).not.toContain('OPERATOR_INGEST_SECRET')
    }
  })
})
