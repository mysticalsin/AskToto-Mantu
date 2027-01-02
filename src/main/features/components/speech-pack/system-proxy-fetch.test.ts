import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveEgressPolicy } from '../../../net/egress-policy'
import { DEFAULT_TIMING, downloadVerified, type DownloadDeps } from './download'
import { createSystemProxyFetch } from './system-proxy-fetch'

// The transport stands in for Electron's net.request, which resolves the system proxy or PAC file for the URL it is
// given. What matters here is that every hop goes through it with its own URL, and that the pins still hold.
const BODY = Buffer.from('0123456789abcdef')
const SHA = createHash('sha256').update(BODY).digest('hex')
const MODEL = `https://huggingface.co/acme/model/resolve/${'a'.repeat(40)}/weights.bin`
const CDN = 'https://cdn.example.test/files/weights'

type Reply =
  | { redirect: string }
  | { status?: number; headers?: Record<string, string>; chunks: Buffer[]; cutWith?: string }
  | { error: string }

function transport(reply: (url: string, headers: Record<string, string>, index: number) => Reply) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = []
  const request = vi.fn((options: { url: string; headers?: Record<string, string> }) => {
    const headers = options.headers ?? {}
    const index = calls.push({ url: options.url, headers }) - 1
    const req = Object.assign(new EventEmitter(), {
      abort: vi.fn(),
      end: (): void => {
        queueMicrotask(() => {
          const answer = reply(options.url, headers, index)
          if ('error' in answer) return void req.emit('error', new Error(answer.error))
          if ('redirect' in answer) return void req.emit('redirect', 302, 'GET', answer.redirect, {})
          const body = Readable.from(
            (async function* () {
              yield* answer.chunks
              if (!answer.cutWith) return
              // The cut comes once the bytes before it are on disk. After a fixed pause a busy machine had not read them
              // yet: they went with the connection, and the download rightly began again at byte 0.
              const sent = Buffer.concat(answer.chunks).length
              await vi.waitFor(
                async () => expect((await stat(join(dir, 'weights.bin.partial'))).size).toBe(sent),
                10_000
              )
              throw new Error(answer.cutWith)
            })()
          )
          req.emit('response', Object.assign(body, { statusCode: answer.status ?? 200, headers: answer.headers ?? {} }))
        })
      }
    })
    return req
  })
  return { calls, request: request as never }
}

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'metis-system-proxy-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const deps = (fetch: typeof globalThis.fetch): DownloadDeps => ({
  fetch,
  sleep: async () => {},
  random: () => 0,
  timing: DEFAULT_TIMING
})
const download = (fetch: typeof globalThis.fetch): Promise<void> =>
  downloadVerified(
    {
      url: MODEL,
      dest: join(dir, 'weights.bin'),
      bytes: BODY.length,
      sha256: SHA,
      signal: new AbortController().signal,
      onProgress: () => {}
    },
    deps(fetch)
  )

describe('system proxy fetch for speech model downloads', () => {
  it('sends every hop through the system transport with its own URL, so each host gets its own proxy route', async () => {
    const net = transport((url) => (url === MODEL ? { redirect: CDN } : { chunks: [BODY] }))
    await download(createSystemProxyFetch({ request: net.request, env: {} }))
    expect(net.calls.map((call) => call.url)).toEqual([MODEL, CDN])
    expect(await readFile(join(dir, 'weights.bin'))).toEqual(BODY)
  })

  it('refuses a redirect to a host outside the managed egress allowlist before requesting it', async () => {
    const restore = setActiveEgressPolicy(['huggingface.co'])
    try {
      const net = transport(() => ({ redirect: CDN }))
      await expect(download(createSystemProxyFetch({ request: net.request, env: {} }))).rejects.toMatchObject({
        kind: 'http',
        message: 'cdn.example.test is not in the managed egress allowlist'
      })
      expect(net.calls.map((call) => call.url)).toEqual([MODEL])
    } finally {
      restore()
    }
  })

  it('resumes with Range after the connection is cut', async () => {
    const net = transport(
      (_url, headers): Reply =>
        headers.Range
          ? {
              status: 206,
              headers: { etag: '"v1"', 'content-range': `bytes 6-${BODY.length - 1}/${BODY.length}` },
              chunks: [BODY.subarray(6)]
            }
          : { headers: { etag: '"v1"' }, chunks: [BODY.subarray(0, 6)], cutWith: 'net::ERR_CONNECTION_RESET' }
    )
    await download(createSystemProxyFetch({ request: net.request, env: {} }))
    expect(net.calls.map((call) => call.headers.Range)).toEqual([undefined, 'bytes=6-'])
    expect(await readFile(join(dir, 'weights.bin'))).toEqual(BODY)
  })

  it('refuses bytes that do not match the pinned hash', async () => {
    const net = transport(() => ({ chunks: [Buffer.alloc(BODY.length, 7)] }))
    await expect(download(createSystemProxyFetch({ request: net.request, env: {} }))).rejects.toMatchObject({
      kind: 'tamper'
    })
    await expect(readFile(join(dir, 'weights.bin'))).rejects.toThrow()
  })

  it('keeps the network error name when the proxy refuses the connection', async () => {
    const net = transport(() => ({ error: 'net::ERR_TUNNEL_CONNECTION_FAILED' }))
    const fetch = createSystemProxyFetch({ request: net.request, env: {} })
    await expect(fetch(MODEL, { redirect: 'manual' })).rejects.toMatchObject({
      code: 'ERR_TUNNEL_CONNECTION_FAILED'
    })
  })

  it('leaves an environment proxy to the main-process fetch, which already honours it and NO_PROXY', async () => {
    const net = transport(() => ({ chunks: [BODY] }))
    const envFetch = vi.fn(async () => new Response(BODY))
    await download(
      createSystemProxyFetch({
        request: net.request,
        env: { HTTPS_PROXY: 'http://proxy.example.test:8080' },
        envFetch: envFetch as never
      })
    )
    expect(envFetch).toHaveBeenCalledTimes(1)
    expect(net.calls).toEqual([])
  })
})

describe('a reply that cannot become a Response', () => {
  const hung = Symbol('still pending')
  const settle = (fetch: typeof globalThis.fetch): Promise<unknown> =>
    Promise.race([fetch(MODEL, { redirect: 'manual' }).catch((error: unknown) => error), delay(200).then(() => hung)])

  it.each([204, 304, 999])('rejects status %i at once instead of waiting for the request timeout', async (status) => {
    const net = transport(() => ({ status, chunks: [BODY] }))
    const outcome = await settle(createSystemProxyFetch({ request: net.request, env: {} }))
    expect(outcome).not.toBe(hung)
    expect(outcome instanceof Error).toBe(true)
  })

  it('rejects a redirect whose target cannot be a header', async () => {
    const net = transport(() => ({ redirect: 'https://cdn.example.test/a\nb' }))
    const outcome = await settle(createSystemProxyFetch({ request: net.request, env: {} }))
    expect(outcome).not.toBe(hung)
    expect(outcome instanceof Error).toBe(true)
  })
})
