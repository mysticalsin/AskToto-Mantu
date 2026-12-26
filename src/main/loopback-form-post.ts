import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

/**
 * Shared OAuth loopback receivers.
 *
 * listenLoopback is the work-account and Microsoft 365 receiver. The redirect is `http://localhost:<port>`, the
 * registered "Mobile and desktop" redirect (Entra ignores the port). Windows may resolve `localhost` to ::1 or to
 * 127.0.0.1, so the same port is listened on both loopback addresses and nothing else; a port taken on one family is
 * retried on a new one. The answer is taken by form_post only (never from the address bar or history), once, with the
 * state nonce checked in constant time. The listener closes on the first valid answer, on `close()`, and on a listener
 * error.
 *
 * listenLoopbackQuery is the ClickUp and Plane receiver. Their authorization servers answer on the redirect URL
 * (response mode query, not form_post). The redirect stays `http://127.0.0.1:<port><path>`, the address registered
 * with each provider, and the socket is that literal only: on Windows `localhost` can resolve to ::1. The peer
 * check, constant-time state compare, and body cap match listenLoopback.
 */
export const LOOPBACK_BODY_LIMIT = 16_384
export const LOOPBACK_TRIES = 5

/** Only the machine's own loopback may talk to the listener (IPv4, IPv6, or IPv4 mapped into IPv6). */
export const isLoopbackAddress = (address: string | undefined): boolean =>
  address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'

const sameState = (given: string | null, expected: string): boolean => {
  const a = Buffer.from(given ?? '')
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export type LoopbackAnswer =
  | { kind: 'code'; code: string; clientInfo: string | null }
  /** `text` is the raw error description; callers classify it and must not log or surface it. */
  | { kind: 'error'; text: string }

export interface LoopbackListener {
  redirectUri: string
  /** Settles on the first valid answer, or on a listener error. Never rejects. */
  answer: Promise<LoopbackAnswer>
  close(): void
}

export async function listenLoopback(opts: {
  state: string
  /** The one static page shown in the browser; it never echoes request data. */
  page(ok: boolean): string
  bodyLimit?: number
  /** Test seam. */
  createServer?: (handler: (req: IncomingMessage, res: ServerResponse) => void) => Server
}): Promise<LoopbackListener> {
  const make = opts.createServer ?? createServer
  const limit = opts.bodyLimit ?? LOOPBACK_BODY_LIMIT
  let settled = false
  let resolveAnswer!: (a: LoopbackAnswer) => void
  const answer = new Promise<LoopbackAnswer>((r) => {
    resolveAnswer = r
  })
  let servers: Server[] = []
  const close = (): void => {
    for (const server of servers) {
      server.close()
      server.closeAllConnections?.()
    }
  }
  const finish = (a: LoopbackAnswer): void => {
    settled = true
    close()
    resolveAnswer(a)
  }
  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    const reply = (status: number, text: string): void => {
      res.writeHead(status, { 'Content-Type': 'text/plain' })
      res.end(text)
    }
    try {
      if (!isLoopbackAddress(req.socket.remoteAddress)) return reply(403, 'Forbidden.')
      if (settled) return reply(409, 'Already answered.')
      const query = new URL(req.url || '/', 'http://localhost').searchParams
      if (req.method !== 'POST') {
        // A code or error in the address is never taken: the tenant answers by form_post only.
        if (query.has('code') || query.has('error')) return reply(400, 'Use form_post.')
        res.writeHead(204)
        res.end()
        return
      }
      let body = ''
      let tooLong = false
      req.on('data', (chunk: Buffer) => {
        if (tooLong) return
        body += chunk.toString()
        if (body.length > limit) {
          tooLong = true
          reply(413, 'Too large.')
          req.destroy()
        }
      })
      req.on('end', () => {
        if (tooLong) return
        try {
          if (settled) return reply(409, 'Already answered.')
          const params = new URLSearchParams(body)
          const code = params.get('code')
          const err = params.get('error_description') || params.get('error')
          // Stray posts (probes) are ignored: keep listening for the real answer.
          if (!code && !err) return reply(200, '')
          if (!sameState(params.get('state'), opts.state)) return reply(400, 'Invalid state.')
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
          res.end(opts.page(Boolean(code)))
          finish(
            code
              ? { kind: 'code', code, clientInfo: params.get('client_info') }
              : { kind: 'error', text: err ?? '' }
          )
        } catch {
          reply(400, 'Bad request.')
        }
      })
    } catch {
      reply(400, 'Bad request.')
    }
  }
  const listen = (srv: Server, port: number, host: string): Promise<number> =>
    new Promise((done, fail) => {
      srv.once('error', fail)
      srv.listen(port, host, () => {
        const addr = srv.address()
        done(typeof addr === 'object' && addr ? addr.port : 0)
      })
    })
  for (let tries = 0; ; tries++) {
    const v4 = make(handle)
    const v6 = make(handle)
    servers = [v4, v6]
    try {
      const port = await listen(v4, 0, '127.0.0.1')
      // IPv6 may be absent; any other failure (a busy port included) is retried on a new port.
      await listen(v6, port, '::1').catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'EADDRNOTAVAIL' && e.code !== 'EAFNOSUPPORT') throw e
      })
      for (const server of servers) server.on('error', () => finish({ kind: 'error', text: '' }))
      return { redirectUri: `http://localhost:${port}`, answer, close }
    } catch (e) {
      close()
      if (tries >= LOOPBACK_TRIES - 1 || (e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e
    }
  }
}

export type QueryLoopbackAnswer =
  | { kind: 'code'; code: string }
  /** `description` is the provider's error text. Callers classify it and must not log it. */
  | { kind: 'error'; error: string; description: string }

export interface QueryLoopbackListener {
  /** Literal `http://127.0.0.1:<port><callbackPath>`. */
  redirectUri: string
  /** Settles on the first valid answer, on `close()`, or on a listener error. Never rejects. */
  answer: Promise<QueryLoopbackAnswer>
  close(): void
}

const PAGE_HEADERS = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }

/**
 * Query-string loopback for providers that do not support `response_mode=form_post`.
 * One answer, from a GET on `callbackPath` only. A form body is never the answer.
 */
export async function listenLoopbackQuery(opts: {
  state: string
  /** Static page. It must not echo the request. */
  page(ok: boolean): string
  callbackPath: string
  onStateMismatch?: () => void
  bodyLimit?: number
  /** Test seam. */
  createServer?: (handler: (req: IncomingMessage, res: ServerResponse) => void) => Server
}): Promise<QueryLoopbackListener> {
  const make = opts.createServer ?? createServer
  const limit = opts.bodyLimit ?? LOOPBACK_BODY_LIMIT
  const callbackPath = opts.callbackPath.startsWith('/') ? opts.callbackPath : `/${opts.callbackPath}`
  let settled = false
  let claimed = false
  let resolveAnswer!: (a: QueryLoopbackAnswer) => void
  const answer = new Promise<QueryLoopbackAnswer>((resolve) => {
    resolveAnswer = resolve
  })
  let servers: Server[] = []
  const shutdown = (): void => {
    for (const server of servers) {
      server.close()
      server.closeAllConnections?.()
    }
  }
  const finish = (result: QueryLoopbackAnswer): void => {
    if (settled) return
    settled = true
    shutdown()
    resolveAnswer(result)
  }
  const close = (): void => {
    if (settled) {
      shutdown()
      return
    }
    finish({ kind: 'error', error: '', description: '' })
  }
  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    let replied = false
    const reply = (status: number, text = ''): void => {
      if (replied) return
      replied = true
      if (status === 204) {
        res.writeHead(204)
        res.end()
      } else {
        res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(text)
      }
      req.resume()
    }
    const take = (result: QueryLoopbackAnswer, ok: boolean): void => {
      if (replied || settled || claimed) return reply(409, 'Already answered.')
      let html = ''
      try {
        html = opts.page(ok)
      } catch {
        return reply(400, 'Bad request.')
      }
      claimed = true
      replied = true
      res.writeHead(200, PAGE_HEADERS)
      // Close only after the page is flushed, so the browser still receives it.
      res.end(html, () => finish(result))
    }
    try {
      if (!isLoopbackAddress(req.socket?.remoteAddress)) return reply(403, 'Forbidden.')
      if (settled) return reply(409, 'Already answered.')
      const rawUrl = req.url || '/'
      if (rawUrl.length > limit) return reply(413, 'Too large.')
      let received = 0
      let tooLong = false
      req.on('data', (chunk: Buffer) => {
        if (tooLong || replied) return
        received += chunk.length
        if (received > limit) {
          tooLong = true
          reply(413, 'Too large.')
          req.destroy()
        }
      })
      req.on('end', () => {
        if (tooLong || replied) return
        try {
          if (settled) return reply(409, 'Already answered.')
          if (req.method !== 'GET') return reply(204, '')
          const parsed = new URL(rawUrl, 'http://127.0.0.1')
          if (parsed.pathname !== callbackPath) return reply(204, '')
          const code = parsed.searchParams.get('code')
          const error = parsed.searchParams.get('error') || ''
          const description = parsed.searchParams.get('error_description') || ''
          if (!code && !error && !description) return reply(204, '')
          if (!sameState(parsed.searchParams.get('state'), opts.state)) {
            try {
              opts.onStateMismatch?.()
            } catch {
              // A failed audit must not accept the code or skip the 400.
            }
            return reply(400, 'Invalid state.')
          }
          if (code) take({ kind: 'code', code }, true)
          else take({ kind: 'error', error, description }, false)
        } catch {
          reply(400, 'Bad request.')
        }
      })
      req.on('error', () => {
        if (!replied && !settled) reply(400, 'Bad request.')
      })
    } catch {
      reply(400, 'Bad request.')
    }
  }
  const server = make(handle)
  servers = [server]
  try {
    const port = await new Promise<number>((done, fail) => {
      const onError = (err: Error): void => fail(err)
      server.once('error', onError)
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', onError)
        const addr = server.address()
        done(typeof addr === 'object' && addr ? addr.port : 0)
      })
    })
    server.on('error', () => finish({ kind: 'error', error: '', description: '' }))
    return { redirectUri: `http://127.0.0.1:${port}${callbackPath}`, answer, close }
  } catch (e) {
    close()
    throw e
  }
}
