import { EventEmitter } from 'node:events'
import type { Server } from 'node:http'
import { request } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { LOOPBACK_BODY_LIMIT, LOOPBACK_TRIES, isLoopbackAddress, listenLoopback, type LoopbackListener } from './loopback-form-post'

const page = (ok: boolean): string => (ok ? 'ok-page' : 'bad-page')
let open: LoopbackListener | null = null
afterEach(() => {
  open?.close()
  open = null
})

const post = (base: string, body: string) =>
  fetch(`${base}/`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body })
const origin = (l: LoopbackListener): string => l.redirectUri

/** A server that fails to listen with `code` on the given host, else listens on a fixed port. */
function fakeServers(plan: (host: string, attempt: number) => string | null) {
  const made: FakeServer[] = []
  class FakeServer extends EventEmitter {
    closed = false
    host = ''
    constructor() {
      super()
      made.push(this)
    }
    listen(_port: number, host: string, cb: () => void): void {
      this.host = host
      const code = plan(host, Math.floor((made.length - 1) / 2))
      setImmediate(() => {
        if (code) this.emit('error', Object.assign(new Error(code), { code }))
        else cb()
      })
    }
    address() {
      return { port: 40_000 + made.length }
    }
    close(): void {
      this.closed = true
    }
  }
  return { made, create: () => new FakeServer() as unknown as Server }
}

describe('loopback listener: addresses and retries', () => {
  it('answers only loopback peers', () => {
    for (const ok of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) expect(isLoopbackAddress(ok)).toBe(true)
    for (const no of ['192.168.1.4', '10.0.0.1', '::ffff:10.0.0.1', 'fe80::1', undefined]) expect(isLoopbackAddress(no)).toBe(false)
  })

  it('refuses a request from another machine with a 403 and never takes its code', async () => {
    const { PassThrough } = await import('node:stream')
    let handler!: (req: never, res: never) => void
    const fake = fakeServers(() => null)
    open = await listenLoopback({
      state: 's',
      page,
      createServer: ((h: typeof handler) => {
        handler = h
        return fake.create()
      }) as never
    })
    const req = Object.assign(new PassThrough(), { socket: { remoteAddress: '192.168.1.20' }, method: 'POST', url: '/' })
    const out: { status?: number } = {}
    const res = { writeHead: (s: number) => (out.status = s), end: () => undefined }
    handler(req as never, res as never)
    expect(out.status).toBe(403)
    let settled = false
    void open.answer.then(() => (settled = true))
    await new Promise((r) => setTimeout(r, 5))
    expect(settled).toBe(false)
  })

  it('retries a new port when the IPv6 side of the port is taken, and closes the failed pair', async () => {
    const fake = fakeServers((host, attempt) => (host === '::1' && attempt === 0 ? 'EADDRINUSE' : null))
    open = await listenLoopback({ state: 's', page, createServer: fake.create })
    expect(fake.made).toHaveLength(4)
    expect(fake.made.slice(0, 2).every((s) => (s as never as { closed: boolean }).closed)).toBe(true)
    expect(open.redirectUri).toBe(`http://localhost:${40_004}`)
  })

  it('gives up after the try limit when the port is always taken', async () => {
    const fake = fakeServers((host) => (host === '::1' ? 'EADDRINUSE' : null))
    await expect(listenLoopback({ state: 's', page, createServer: fake.create })).rejects.toThrow('EADDRINUSE')
    expect(fake.made).toHaveLength(LOOPBACK_TRIES * 2)
    expect(fake.made.every((s) => (s as never as { closed: boolean }).closed)).toBe(true)
  })

  it('does not retry an error that is not a busy port', async () => {
    const fake = fakeServers((host) => (host === '127.0.0.1' ? 'EACCES' : null))
    await expect(listenLoopback({ state: 's', page, createServer: fake.create })).rejects.toThrow('EACCES')
    expect(fake.made).toHaveLength(2)
  })

  it('tolerates a machine without IPv6: only the IPv4 listener serves', async () => {
    for (const code of ['EADDRNOTAVAIL', 'EAFNOSUPPORT']) {
      const fake = fakeServers((host) => (host === '::1' ? code : null))
      const l = await listenLoopback({ state: 's', page, createServer: fake.create })
      expect(fake.made).toHaveLength(2)
      expect(l.redirectUri).toMatch(/^http:\/\/localhost:\d+$/)
      l.close()
    }
  })
})

describe('loopback listener: the answer', () => {
  it('serves the same port on IPv4 and IPv6 and takes one form_post answer', async () => {
    open = await listenLoopback({ state: 'good', page })
    const port = new URL(open.redirectUri).port
    expect((await post(`http://127.0.0.1:${port}`, '')).status).toBe(200)
    const v6 = await post(`http://[::1]:${port}`, '').then((r) => r.status, () => null)
    if (v6 !== null) expect(v6).toBe(200)
    const ok = await post(origin(open), 'code=abc&state=good&client_info=ci')
    expect(await ok.text()).toBe('ok-page')
    await expect(open.answer).resolves.toEqual({ kind: 'code', code: 'abc', clientInfo: 'ci' })
  })

  it('refuses a wrong state of the same length, and a code in the address', async () => {
    open = await listenLoopback({ state: 'abcd', page })
    expect((await post(origin(open), 'code=x&state=abce')).status).toBe(400)
    expect((await fetch(`${origin(open)}/?code=x&state=abcd`)).status).toBe(400)
    let settled = false
    void open.answer.then(() => (settled = true))
    await new Promise((r) => setTimeout(r, 5))
    expect(settled).toBe(false)
  })

  it('closes the listener after a success and refuses a second post', async () => {
    open = await listenLoopback({ state: 'good', page })
    const base = origin(open)
    await post(base, 'code=first&state=good')
    await expect(open.answer).resolves.toMatchObject({ code: 'first' })
    await expect(post(base, 'code=second&state=good')).rejects.toThrow()
  })

  it('answers a second post that raced the close with 409, never a second code', async () => {
    open = await listenLoopback({ state: 'good', page })
    const port = Number(new URL(open.redirectUri).port)
    // Keep-alive connection: opened before the first answer, used after it.
    const agent = new (await import('node:http')).Agent({ keepAlive: true })
    const send = (body: string) =>
      new Promise<number>((resolve) => {
        const req = request({ host: '127.0.0.1', port, method: 'POST', path: '/', agent, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }, (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        })
        req.on('error', () => resolve(0))
        req.end(body)
      })
    expect(await send('code=first&state=good')).toBe(200)
    expect([0, 409]).toContain(await send('code=second&state=good'))
    await expect(open.answer).resolves.toMatchObject({ code: 'first' })
    agent.destroy()
  })

  it('closes the listener after an identity provider error and reports it', async () => {
    open = await listenLoopback({ state: 'good', page })
    const base = origin(open)
    const r = await post(base, 'error=access_denied&error_description=nope&state=good')
    expect(await r.text()).toBe('bad-page')
    await expect(open.answer).resolves.toEqual({ kind: 'error', text: 'nope' })
    await expect(post(base, 'code=late&state=good')).rejects.toThrow()
  })

  it('cuts a body over the 16 KiB limit with 413 and never answers', async () => {
    expect(LOOPBACK_BODY_LIMIT).toBe(16_384)
    open = await listenLoopback({ state: 'good', page })
    const big = `code=x&state=good&pad=${'a'.repeat(LOOPBACK_BODY_LIMIT)}`
    const status = await post(origin(open), big).then((r) => r.status, () => 413)
    expect(status).toBe(413)
    let settled = false
    void open.answer.then(() => (settled = true))
    await new Promise((r) => setTimeout(r, 5))
    expect(settled).toBe(false)
    expect((await post(origin(open), 'code=ok&state=good')).status).toBe(200)
  })
})
