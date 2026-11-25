import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { newPkce, newState, startLoopback, type LoopbackSession } from './loopback-pkce'

let open: LoopbackSession | null = null
afterEach(() => {
  open?.cancel()
  open = null
  vi.useRealTimers()
})

describe('pkce', () => {
  it('uses S256: challenge is base64url sha256 of the verifier', () => {
    const p = newPkce()
    expect(p.challenge).toBe(createHash('sha256').update(p.verifier).digest('base64url'))
    expect(p.verifier.length).toBeGreaterThanOrEqual(43)
    expect(newState()).not.toBe(newState())
  })
})

/** The tenant's form_post answer. */
const post = (base: string, body: string) =>
  fetch(`${base}/`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body })

describe('startLoopback', () => {
  it('redirects to http://localhost on an ephemeral port, reachable on the IPv4 loopback', async () => {
    open = await startLoopback({ state: 's1' })
    expect(open.redirectUri).toMatch(/^http:\/\/localhost:\d+$/)
    const port = new URL(open.redirectUri).port
    expect((await fetch(`http://127.0.0.1:${port}/favicon.ico`)).status).toBe(204)
    expect(open.redirectUri).not.toMatch(/:0$/)
  })

  it('ignores stray hits and wrong-state hits, then accepts the real redirect', async () => {
    open = await startLoopback({ state: 'good' })
    const base = open.redirectUri
    expect((await fetch(`${base}/favicon.ico`)).status).toBe(204)
    expect((await post(base, 'code=evil&state=bad')).status).toBe(400)
    expect((await post(base, 'code=evil')).status).toBe(400)
    // A code in the address bar is never taken.
    expect((await fetch(`${base}/?code=evil&state=good`)).status).toBe(400)
    const ok = await post(base, 'code=abc&state=good')
    expect(ok.status).toBe(200)
    const body = await ok.text()
    expect(body).not.toContain('abc')
    await expect(open.result).resolves.toEqual({ kind: 'code', code: 'abc' })
  })

  it('returns the error text from an error redirect carrying the state', async () => {
    open = await startLoopback({ state: 'st' })
    const q = new URLSearchParams({ error: 'access_denied', error_description: 'AADSTS65004 declined', state: 'st' })
    await post(open.redirectUri, q.toString())
    const r = await open.result
    expect(r.kind).toBe('error')
    if (r.kind === 'error') expect(r.text).toContain('AADSTS65004')
  })

  it('is single-flight: a second start is refused until the first ends', async () => {
    open = await startLoopback({ state: 'a' })
    await expect(startLoopback({ state: 'b' })).rejects.toThrow('busy')
    open.cancel()
    await expect(open.result).resolves.toEqual({ kind: 'cancelled' })
    open = await startLoopback({ state: 'c' })
  })

  it('times out after 5 minutes by default', async () => {
    vi.useFakeTimers()
    open = await startLoopback({ state: 't' })
    vi.advanceTimersByTime(299_000)
    let settled = false
    void open.result.then(() => {
      settled = true
    })
    await Promise.resolve()
    expect(settled).toBe(false)
    vi.advanceTimersByTime(2_000)
    await expect(open.result).resolves.toEqual({ kind: 'timeout' })
  })
})
