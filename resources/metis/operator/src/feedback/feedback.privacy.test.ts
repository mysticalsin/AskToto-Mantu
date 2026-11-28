import { describe, expect, it } from 'vitest'
import { hmacHex } from '../hmac'
import { sha256Hex } from '../crypto'
import { memoryStore } from '../store'
import { migratedDb, sqliteD1 } from '../test-d1'
import {
  TEST_ADMIN_EMAILS,
  TEST_INGEST_SECRET,
  TEST_OWNER_EMAIL,
  TEST_PROMPT_KEY,
  TEST_TEAM_DOMAIN
} from '../test-fixtures'
import { handleRequest, type Env } from '../index'
import { ingestCanonical, OPERATOR_HMAC_HEADERS } from '../../../src/shared/operator-hmac'

const NOW = 1_800_000_000_000
const DEVICE = 'device-feedback-0001'
const BEARER = 'sk-fixturetokenvalue12345'
const API_KEY = 'sk-ant-fixtureapikeyvalue999'
const GOOGLE_KEY = 'AIzaSyFixtureValue1234567890'
const DOTTED = 'abcdefghijABCDEFGHIJ.abcdefghijABCDEFGHIJ.abcdefghijABCD'

function report(): Record<string, unknown> {
  return {
    v: 1,
    reportId: '11111111-1111-4111-8111-0000000000aa',
    kind: 'bug',
    text: `The window stopped. Bearer ${BEARER} and ${GOOGLE_KEY} were pasted by mistake.`,
    createdAt: '2026-11-27T12:00:00.000Z',
    app: { version: '2.20.0', packaged: true, platform: 'win32', arch: 'x64', osVersion: '10.0' },
    crash: null,
    diagnostics: {
      files: [
        {
          name: 'app.log',
          sha256: 'ab'.repeat(32),
          redactions: 1,
          text: `level=info ${API_KEY} ${DOTTED} appeared in a log line`
        }
      ]
    },
    screenshot: null
  }
}

describe('feedback storage scrub', () => {
  it('stores neither the pasted bearer nor the log api key', async () => {
    const raw = migratedDb()
    const bodyText = JSON.stringify(report())
    const ts = String(NOW)
    const nonce = 'privacy-nonce-1'
    const sig = await hmacHex(TEST_INGEST_SECRET, ingestCanonical(ts, nonce, DEVICE, await sha256Hex(bodyText)))
    const env: Env = {
      OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
      OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
      ADMIN_EMAILS: TEST_ADMIN_EMAILS,
      OWNER_EMAILS: TEST_OWNER_EMAIL,
      TEAM_DOMAIN: TEST_TEAM_DOMAIN,
      OPERATOR_SKILL_PRIVATE_KEY: '',
      DB: sqliteD1(raw)
    }
    const res = await handleRequest(
      new Request('https://operator.test/v1/feedback', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [OPERATOR_HMAC_HEADERS.ts]: ts,
          [OPERATOR_HMAC_HEADERS.nonce]: nonce,
          [OPERATOR_HMAC_HEADERS.device]: DEVICE,
          [OPERATOR_HMAC_HEADERS.sig]: sig
        },
        body: bodyText
      }),
      env,
      {},
      { store: memoryStore(), now: NOW }
    )
    expect(res.status).toBe(200)
    const answered = JSON.stringify(await res.json())
    expect(answered).not.toContain(BEARER)
    expect(answered).not.toContain(API_KEY)
    const stored = JSON.stringify(raw.prepare('SELECT * FROM feedback_reports').all())
    const blobs = JSON.stringify(raw.prepare('SELECT * FROM feedback_blobs').all())
    for (const secret of [BEARER, API_KEY, GOOGLE_KEY, DOTTED]) {
      expect(stored).not.toContain(secret)
      expect(blobs).not.toContain(secret)
    }
    expect(stored).toContain('The window stopped')
    expect(blobs).toContain('level=info')
    const owner = await handleRequest(
      new Request('https://operator.test/v1/admin/feedback.json'),
      env,
      { access: { getIdentity: async () => ({ email: TEST_OWNER_EMAIL }) } },
      { store: memoryStore(), now: NOW }
    )
    const listed = JSON.stringify(await owner.json())
    expect(listed).not.toContain(BEARER)
    expect(listed).not.toContain(API_KEY)
    expect(listed).not.toContain(DEVICE)
  })
})
