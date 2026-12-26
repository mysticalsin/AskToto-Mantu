/**
 * Query-mode loopback (ClickUp and Plane). Their authorization servers answer on the redirect URL,
 * not by form_post. The peer check, constant-time state compare, and body cap still apply.
 */
import { createServer as realCreateServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOOPBACK_BODY_LIMIT, listenLoopbackQuery, type QueryLoopbackListener } from './loopback-form-post'

const spies = vi.hoisted(() => ({
  timingSafeEqual: vi.fn<(a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => boolean>()
}))

vi.mock('node:crypto', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:crypto')>()
  spies.timingSafeEqual.mockImplementation(original.timingSafeEqual)
  return { ...original, timingSafeEqual: spies.timingSafeEqual }
})

const page = (ok: boolean): string => (ok ? 'ok-page' : 'bad-page')

function viewText(view: NodeJS.ArrayBufferView): string {
  return new TextDecoder().decode(view)
}

let open: QueryLoopbackListener | null = null
let handler: ((req: IncomingMessage, res: ServerResponse) => void) | null = null

afterEach(() => {
  open?.close()
  open = null
  handler = null
  spies.timingSafeEqual.mockClear()
})

async function listen(state: string, onStateMismatch?: () => void): Promise<QueryLoopbackListener> {
  handler = null
  open = await listenLoopbackQuery({
    state,
    page,
    callbackPath: '/callback',
    onStateMismatch,
    createServer: (next) => {
      handler = next
      return realCreateServer(next)
    }
  })
  return open
}

async function deliver(remoteAddress: string | undefined, url: string): Promise<number> {
  const req = new PassThrough() as PassThrough & {
    socket: { remoteAddress?: string }
    method: string
    url: string
  }
  req.socket = { remoteAddress }
  req.method = 'GET'
  req.url = url
  let status = 0
  const res = {
    writeHead(code: number) {
      status = code
      return res
    },
    end() {
      return res
    }
  }
  handler!(req as unknown as IncomingMessage, res as unknown as ServerResponse)
  req.end()
  await new Promise((resolve) => setImmediate(resolve))
  return status
}

describe('query loopback', () => {
  it('registers a literal 127.0.0.1 callback and takes one query answer', async () => {
    const listener = await listen('good')
    expect(listener.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    spies.timingSafeEqual.mockClear()
    const ok = await fetch(`${listener.redirectUri}?code=abc&state=good`)
    expect(ok.status).toBe(200)
    expect(await ok.text()).toBe('ok-page')
    expect(ok.headers.get('cache-control')).toBe('no-store')
    const saw = spies.timingSafeEqual.mock.calls.some(([a, b]) => {
      return viewText(a) === 'good' && viewText(b) === 'good'
    })
    expect(saw).toBe(true)
    await expect(listener.answer).resolves.toEqual({ kind: 'code', code: 'abc' })
  })

  it('rejects a non-loopback peer, including a mapped external address, and keeps listening', async () => {
    const listener = await listen('good')
    expect(await deliver('198.51.100.8', '/callback?code=stolen&state=good')).toBe(403)
    expect(await deliver('::ffff:198.51.100.8', '/callback?code=stolen&state=good')).toBe(403)
    expect(await deliver(undefined, '/callback?code=stolen&state=good')).toBe(403)
    let settled = false
    void listener.answer.then(() => {
      settled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(settled).toBe(false)
    expect(await deliver('::ffff:127.0.0.1', '/callback')).toBe(204)
    expect(await deliver('::1', '/callback')).toBe(204)
    const ok = await fetch(`${listener.redirectUri}?code=abc&state=good`)
    expect(ok.status).toBe(200)
    await expect(listener.answer).resolves.toEqual({ kind: 'code', code: 'abc' })
  })

  it('rejects a wrong state in constant time when the lengths match, and ignores a short one safely', async () => {
    const mismatches: unknown[][] = []
    const listener = await listen('abcd', (...args: unknown[]) => {
      mismatches.push(args)
    })
    spies.timingSafeEqual.mockClear()
    expect((await fetch(`${listener.redirectUri}?code=x&state=no`)).status).toBe(400)
    expect(spies.timingSafeEqual).not.toHaveBeenCalled()
    expect((await fetch(`${listener.redirectUri}?code=x&state=abce`)).status).toBe(400)
    const saw = spies.timingSafeEqual.mock.calls.some(([a, b]) => {
      const given = viewText(a)
      const expected = viewText(b)
      return given === 'abce' && expected === 'abcd' && given.length === expected.length
    })
    expect(saw).toBe(true)
    expect(mismatches).toEqual([[], []])
    const ok = await fetch(`${listener.redirectUri}?code=abc&state=abcd`)
    expect(ok.status).toBe(200)
    await expect(listener.answer).resolves.toEqual({ kind: 'code', code: 'abc' })
  })

  it('does not take a code that arrives only in a form body', async () => {
    const listener = await listen('good')
    const posted = await fetch(listener.redirectUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'code=from-body&state=good'
    })
    expect(posted.status).toBe(204)
    let settled = false
    void listener.answer.then(() => {
      settled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(settled).toBe(false)
    const ok = await fetch(`${listener.redirectUri}?code=from-query&state=good`)
    expect(ok.status).toBe(200)
    await expect(listener.answer).resolves.toEqual({ kind: 'code', code: 'from-query' })
  })

  it('reports a provider error without echoing it, then closes', async () => {
    const listener = await listen('good')
    const res = await fetch(`${listener.redirectUri}?error=access_denied&error_description=nope&state=good`)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('bad-page')
    await expect(listener.answer).resolves.toEqual({
      kind: 'error',
      error: 'access_denied',
      description: 'nope'
    })
    await expect(fetch(`${listener.redirectUri}?code=late&state=good`)).rejects.toThrow()
  })

  it('cuts an oversized query or body and still accepts a later answer', async () => {
    const listener = await listen('good')
    const pad = 'a'.repeat(LOOPBACK_BODY_LIMIT)
    const huge = `/callback?code=stolen&state=good&pad=${pad}`
    expect(huge.length).toBeGreaterThan(LOOPBACK_BODY_LIMIT)
    expect(await deliver('127.0.0.1', huge)).toBe(413)
    const posted = new URL(listener.redirectUri)
    posted.searchParams.set('code', 'stolen')
    posted.searchParams.set('state', 'good')
    const status = await fetch(posted, { method: 'POST', body: `pad=${pad}` }).then((res) => res.status, () => 413)
    expect(status).toBe(413)
    let settled = false
    void listener.answer.then(() => {
      settled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(settled).toBe(false)
    const ok = await fetch(`${listener.redirectUri}?code=abc&state=good`)
    expect(ok.status).toBe(200)
    await expect(listener.answer).resolves.toEqual({ kind: 'code', code: 'abc' })
  })

  it('ignores a code on a POST query string or on another path, then takes a real GET', async () => {
    const listener = await listen('good')
    const posted = new URL(listener.redirectUri)
    posted.searchParams.set('code', 'from-post-query')
    posted.searchParams.set('state', 'good')
    expect((await fetch(posted, { method: 'POST', body: 'unused=1' })).status).toBe(204)
    const offPath = '/other?code=from-path&state=good'
    expect(await deliver('127.0.0.1', offPath)).toBe(204)
    let settled = false
    void listener.answer.then(() => {
      settled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(settled).toBe(false)
    const ok = await fetch(`${listener.redirectUri}?code=from-query&state=good`)
    expect(ok.status).toBe(200)
    await expect(listener.answer).resolves.toEqual({ kind: 'code', code: 'from-query' })
  })

  it('rejects a missing state without calling timingSafeEqual', async () => {
    const mismatches: unknown[][] = []
    const listener = await listen('abcd', (...args: unknown[]) => {
      mismatches.push(args)
    })
    spies.timingSafeEqual.mockClear()
    expect((await fetch(`${listener.redirectUri}?code=x`)).status).toBe(400)
    expect(spies.timingSafeEqual).not.toHaveBeenCalled()
    expect(mismatches).toEqual([[]])
    const ok = await fetch(`${listener.redirectUri}?code=abc&state=abcd`)
    expect(ok.status).toBe(200)
    await expect(listener.answer).resolves.toEqual({ kind: 'code', code: 'abc' })
  })

  it('closes after the first code so a later code cannot replace it', async () => {
    const listener = await listen('good')
    const first = await fetch(`${listener.redirectUri}?code=first&state=good`)
    expect(first.status).toBe(200)
    expect(await first.text()).toBe('ok-page')
    await expect(listener.answer).resolves.toEqual({ kind: 'code', code: 'first' })
    await expect(fetch(`${listener.redirectUri}?code=second&state=good`)).rejects.toThrow()
  })
})
