import { timingSafeEqual } from 'node:crypto'
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'

export interface FmGateExpectation {
  token: string
  port: number
  /** Localhost HTTP origins are the dev server. Packaged builds leave this false. */
  allowDevOrigin?: boolean
}

function devHttpOrigin(origin: string): boolean {
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.username || url.password || url.protocol !== 'http:') return false
  if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') return false
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return false
  const port = url.port === '' ? 80 : Number(url.port)
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

/** A browser always sends Origin. Absent means the in-process client. Cross-site origins are refused. */
export function fmOriginAllowed(origin: string | null | undefined, allowDevOrigin: boolean): boolean {
  if (origin === undefined || origin === null || origin === '') return true
  if (origin === 'null' || origin === 'file://' || origin.startsWith('file://')) return true
  if (!allowDevOrigin) return false
  return devHttpOrigin(origin)
}

/** 200 only for a loopback Host, an allowed Origin, and the per-launch bearer. */
export function authorizeFmRequest(
  headers: { authorization?: string | null; host?: string | null; origin?: string | null },
  expected: FmGateExpectation
): 200 | 401 | 403 {
  const host = (headers.host ?? '').split(',')[0]?.trim().toLowerCase() ?? ''
  const allowed = new Set([
    `127.0.0.1:${expected.port}`,
    `localhost:${expected.port}`,
    `[::1]:${expected.port}`
  ])
  if (!allowed.has(host)) return 403
  if (!fmOriginAllowed(headers.origin, expected.allowDevOrigin === true)) return 403
  const presented = /^Bearer\s+(\S+)\s*$/i.exec(headers.authorization ?? '')?.[1] ?? ''
  const token = expected.token
  if (presented.length === 0 || presented.length !== token.length) return 401
  const left = Buffer.from(presented)
  const right = Buffer.from(token)
  if (left.length !== right.length || !timingSafeEqual(left, right)) return 401
  return 200
}

export interface FmLoopbackGate {
  port: number
  baseURL: string
  close: () => Promise<void>
}

export function requestUnixHttp(
  socketPath: string,
  requestPath: string,
  init: { method?: string; headers?: Record<string, string | string[] | undefined>; signal?: AbortSignal } = {}
): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        socketPath,
        path: requestPath,
        method: init.method ?? 'GET',
        headers: { ...init.headers, host: '127.0.0.1' }
      },
      (res) => {
        res.resume()
        res.on('end', () => resolve({ status: res.statusCode ?? 0 }))
      }
    )
    const abort = (): void => {
      req.destroy()
      reject(new Error('aborted'))
    }
    if (init.signal?.aborted) {
      abort()
      return
    }
    init.signal?.addEventListener('abort', abort, { once: true })
    req.on('error', reject)
    req.end()
  })
}

/**
 * Loopback proxy in front of `fm serve`. The model itself is a Unix socket, not a TCP port.
 * Callers need this launch's bearer, a loopback Host, and an Origin that belongs to the app.
 */
export function createFmLoopbackGate(options: {
  token: string
  upstreamPort?: number
  socketPath?: string
  allowDevOrigin?: boolean
}): Promise<FmLoopbackGate> {
  if ((options.socketPath == null) === (options.upstreamPort == null)) {
    return Promise.reject(new Error('fm gate needs a unix socket or an upstream port'))
  }
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const address = server.address()
    const port = address && typeof address === 'object' ? address.port : 0
    const decision = authorizeFmRequest(
      {
        authorization: typeof req.headers.authorization === 'string' ? req.headers.authorization : null,
        host: typeof req.headers.host === 'string' ? req.headers.host : null,
        origin: typeof req.headers.origin === 'string' ? req.headers.origin : null
      },
      { token: options.token, port, allowDevOrigin: options.allowDevOrigin === true }
    )
    if (decision !== 200) {
      res.writeHead(decision, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(decision === 401 ? 'unauthorized' : 'forbidden')
      return
    }
    const upstream = httpRequest(
      options.socketPath
        ? {
            socketPath: options.socketPath,
            path: req.url,
            method: req.method,
            headers: { ...req.headers, host: '127.0.0.1' }
          }
        : {
            host: '127.0.0.1',
            port: options.upstreamPort,
            path: req.url,
            method: req.method,
            headers: { ...req.headers, host: `127.0.0.1:${options.upstreamPort}` }
          },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers)
        up.pipe(res)
      }
    )
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      res.end()
    })
    req.pipe(upstream)
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('fm loopback gate has no port'))
        return
      }
      resolve({
        port: address.port,
        baseURL: `http://127.0.0.1:${address.port}/v1`,
        close: () =>
          new Promise((done) => {
            server.close(() => done())
          })
      })
    })
  })
}
