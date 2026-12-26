// Only a well-formed client_info is forwarded to the sign-in library (0a2509426f).
import type { AccountInfo, AuthenticationResult, PublicClientApplication } from '@azure/msal-node'
import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { beginSignIn, endSignIn } from './auth-sign-in-attempt'
import { interactiveSignIn } from './auth-interactive'

const SEED = 20261129
const ID = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-'
const idArb = fc.stringOf(fc.constantFrom(...ID), { minLength: 1, maxLength: 24 })

/** The shape the sign-in library accepts: base64url JSON `{ uid, utid }` with short ids. */
function wellFormed(raw: string): boolean {
  if (!raw || raw.length > 1024 || !/^[A-Za-z0-9_-]+={0,2}$/.test(raw)) return false
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null) return false
    const { uid, utid } = parsed as Record<string, unknown>
    const id = /^[A-Za-z0-9._-]{1,128}$/
    return typeof uid === 'string' && typeof utid === 'string' && id.test(uid) && id.test(utid)
  } catch {
    return false
  }
}

function encode(uid: string, utid: string, extra: boolean): string {
  const body = extra ? { uid, utid, n: 1 } : { uid, utid }
  return Buffer.from(JSON.stringify(body)).toString('base64url')
}

const RESULT = { account: { username: 'user@example.com' } as AccountInfo } as AuthenticationResult

beforeEach(() => beginSignIn())
afterEach(() => endSignIn())

describe('client_info is passed on only when it has the library shape (0a2509426f)', () => {
  it('a malformed field is omitted and a well-formed one is forwarded unchanged', async () => {
    const valid = fc.tuple(idArb, idArb, fc.boolean()).map(([uid, utid, extra]) => encode(uid, utid, extra))
    const invalid = fc.string({ minLength: 1, maxLength: 80 }).filter((text) => !wellFormed(text))
    await fc.assert(
      fc.asyncProperty(fc.oneof(valid, invalid), async (raw) => {
        let seen!: (url: string) => void
        const url = new Promise<string>((resolve) => {
          seen = resolve
        })
        const acquire = vi.fn(async (request: { clientInfo?: string }) => {
          void request
          return RESULT
        })
        const pca = {
          getAuthCodeUrl: vi.fn(async (req: { redirectUri: string; state: string }) => {
            const u = new URL('https://login.example.test/authorize')
            u.searchParams.set('redirect_uri', req.redirectUri)
            u.searchParams.set('state', req.state)
            return u.toString()
          }),
          acquireTokenByCode: acquire
        } as unknown as PublicClientApplication
        const flow = interactiveSignIn(pca, ['User.Read'], async (next) => seen(next))
        const browser = await url
        const redirect = new URL(new URL(browser).searchParams.get('redirect_uri') as string)
        const state = new URL(browser).searchParams.get('state') as string
        const body = new URLSearchParams({ code: 'synthetic', state, client_info: raw })
        const page = await fetch(`${redirect.origin}/`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body
        })
        expect(page.ok).toBe(true)
        await flow
        const sent = acquire.mock.calls[0]?.[0]
        if (wellFormed(raw)) expect(sent.clientInfo).toBe(raw)
        else expect(sent.clientInfo).toBeUndefined()
      }),
      { seed: SEED, numRuns: 24 }
    )
  })
})
