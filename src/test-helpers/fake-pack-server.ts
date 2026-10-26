/**
 * An in-process HTTP server for download tests (LS-2). Loopback only; never imported by production code.
 *
 * It serves small synthetic files by path with a strong ETag and `Range`/`If-Range` semantics, and injects faults
 * on request. Each fault is queued and consumed by the next matching request, so a test states the exact sequence
 * ("cut the first response at 30%, then serve normally"). It records every request so a test can assert that a
 * transfer resumed with `Range` instead of restarting, or that a blocked transfer sent nothing at all.
 * The real model manifest is never fetched in tests.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FakePackRequest {
  method: string
  path: string
  range: string | null
  ifRange: string | null
}

type Fault =
  | { kind: 'cut'; after: number }
  | { kind: 'status'; code: number; retryAfter?: number }
  | { kind: 'flip'; index: number }
  | { kind: 'html' }

export interface FakePackServer {
  base: string
  requests: FakePackRequest[]
  url(path: string): string
  /**
   * The next response for `path` (any path when omitted) sends `after` body bytes, then holds the connection open.
   * It is dropped only by `releaseCut()`, so a test decides when the client has consumed the bytes instead of racing
   * a timer: dropping a stream with unread chunks makes the reader discard them, and the resume offset would depend
   * on machine load.
   */
  cutAfter(after: number, path?: string): void
  /** Drops every connection held by `cutAfter`. A no-op when none is held. */
  releaseCut(): void
  /** The next `times` requests answer with this status (and an optional Retry-After in seconds). */
  status(code: number, retryAfter?: number, times?: number, path?: string): void
  /** The next `times` responses carry one wrong byte at absolute offset `index`. */
  flipByte(index: number, times?: number, path?: string): void
  /** The next `times` responses are an HTML page served with a 200. */
  html(times?: number, path?: string): void
  /** Later responses use a new ETag, so an `If-Range` carrying the old one no longer matches. */
  changeEtag(): void
  /** While true, every connection is closed as soon as it is accepted. */
  refuseConnections(refuse?: boolean): void
  close(): Promise<void>
}

export async function fakePackServer(files: Record<string, Buffer>): Promise<FakePackServer> {
  const requests: FakePackRequest[] = []
  const faults: { path: string | undefined; fault: Fault; times: number }[] = []
  let etag = '"fake-pack-v1"'
  let refusing = false
  const held = new Set<ServerResponse>()

  const nextFault = (path: string): Fault | null => {
    const index = faults.findIndex((entry) => entry.path === undefined || entry.path === path)
    if (index < 0) return null
    const entry = faults[index]
    if (--entry.times <= 0) faults.splice(index, 1)
    return entry.fault
  }

  const respond = (req: IncomingMessage, res: ServerResponse): void => {
    const path = new URL(req.url ?? '/', 'http://fake.invalid').pathname
    const range = typeof req.headers.range === 'string' ? req.headers.range : null
    const ifRange = typeof req.headers['if-range'] === 'string' ? req.headers['if-range'] : null
    requests.push({ method: req.method ?? 'GET', path, range, ifRange })
    const body = files[path]
    if (!body) {
      res.statusCode = 404
      res.end('missing')
      return
    }
    const fault = nextFault(path)
    if (fault?.kind === 'status') {
      res.statusCode = fault.code
      if (fault.retryAfter !== undefined) res.setHeader('retry-after', String(fault.retryAfter))
      res.setHeader('content-type', 'text/plain')
      res.end('unavailable')
      return
    }
    if (fault?.kind === 'html') {
      res.statusCode = 200
      res.setHeader('content-type', 'text/html')
      res.end('<html><body>Sign in to continue</body></html>')
      return
    }
    const wanted = /^bytes=(\d+)-$/.exec(range ?? '')
    const resume = wanted !== null && ifRange === etag
    const start = resume ? Number(wanted?.[1]) : 0
    const payload = Buffer.from(body)
    if (fault?.kind === 'flip' && fault.index < payload.length) payload[fault.index] ^= 0xff
    const slice = payload.subarray(start)
    res.statusCode = resume ? 206 : 200
    res.setHeader('content-type', 'application/octet-stream')
    res.setHeader('etag', etag)
    res.setHeader('content-length', String(slice.length))
    if (resume) res.setHeader('content-range', `bytes ${start}-${payload.length - 1}/${payload.length}`)
    if (fault?.kind === 'cut') {
      held.add(res)
      res.on('close', () => held.delete(res))
      res.write(slice.subarray(0, fault.after))
      return
    }
    res.end(slice)
  }

  const server = createServer(respond)
  server.on('connection', (socket) => {
    if (refusing) socket.destroy()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const queue = (fault: Fault, times: number, path: string | undefined): void => {
    faults.push({ path, fault, times })
  }
  return {
    base,
    requests,
    url: (path) => `${base}${path}`,
    cutAfter: (after, path) => queue({ kind: 'cut', after }, 1, path),
    releaseCut: () => {
      for (const res of [...held]) res.destroy()
    },
    status: (code, retryAfter, times = 1, path) => queue({ kind: 'status', code, retryAfter }, times, path),
    flipByte: (index, times = 1, path) => queue({ kind: 'flip', index }, times, path),
    html: (times = 1, path) => queue({ kind: 'html' }, times, path),
    changeEtag: () => {
      etag = `"fake-pack-v${Math.random().toString(36).slice(2)}"`
    },
    refuseConnections: (refuse = true) => {
      refusing = refuse
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  }
}
