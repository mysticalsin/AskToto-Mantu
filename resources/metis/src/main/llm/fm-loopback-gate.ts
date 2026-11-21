import { timingSafeEqual } from 'node:crypto'
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'

export interface FmGateExpectation {
  token: string
  port: number
}

/** 200 only when Host is this launch's loopback port and Authorization is the per-launch bearer. */
export function authorizeFmRequest(
  headers: { authorization?: string | null; host?: string | null },
  expected: FmGateExpectation
): 200 | 401 | 403 {
  const host = (headers.host ?? '').split(',')[0]?.trim().toLowerCase() ?? ''
  const allowed = new Set([
    `127.0.0.1:${expected.port}`,
    `localhost:${expected.port}`,
    `[::1]:${expected.port}`
  ])
  if (!allowed.has(host)) return 403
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

/**
 * Loopback proxy in front of `fm serve`. The upstream port is not published. Callers that do not
 * present this launch's token, or that send a non-loopback Host, never reach the model.
 */
export function createFmLoopbackGate(options: { token: string; upstreamPort: number }): Promise<FmLoopbackGate> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const address = server.address()
    const port = address && typeof address === 'object' ? address.port : 0
    const decision = authorizeFmRequest(
      {
        authorization: typeof req.headers.authorization === 'string' ? req.headers.authorization : null,
        host: typeof req.headers.host === 'string' ? req.headers.host : null
      },
      { token: options.token, port }
    )
    if (decision !== 200) {
      res.writeHead(decision, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(decision === 401 ? 'unauthorized' : 'forbidden')
      return
    }
    const upstream = httpRequest(
      {
        host: '127.0.0.1',
        port: options.upstreamPort,
        path: req.url,
        method: req.method,
        headers: {
          ...req.headers,
          host: `127.0.0.1:${options.upstreamPort}`
        }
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
