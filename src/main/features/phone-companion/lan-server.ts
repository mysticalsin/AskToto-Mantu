import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { networkInterfaces } from 'node:os'
import { Readable } from 'node:stream'
import type { PhoneCaptureItem, PhoneCaptureKind, PhoneCompanionStatus } from '@shared/local-tools'
import { buildMobileHtml } from './mobile-page'
import { generateQrSvg } from './qr-svg'

const BIND_HOST = '0.0.0.0'
const COOKIE_NAME = 'metis_phone_session'
const MAX_BODY_BYTES = 12 * 1024 * 1024
const MAX_RECENT_CAPTURES = 20
const MAX_SESSIONS = 32
const SESSION_TTL_MS = 24 * 60 * 60 * 1000
const PIN_RATE_LIMIT_MAX_FAILURES = 5
const PIN_RATE_LIMIT_WINDOW_MS = 60_000
const MAX_RATE_LIMIT_IPS = 256

export type LanServerState =
  | { kind: 'stopped' }
  | { kind: 'starting'; promise: Promise<PhoneCompanionStatus>; generation: number }
  | {
      kind: 'running'
      server: Server
      boundPort: number
      lanHost: string
      pairingPin: string
      qrSvg: string
      generation: number
    }
  | { kind: 'stopping'; promise: Promise<PhoneCompanionStatus>; generation: number }

export interface PhoneCapturePayload {
  id: string
  kind: PhoneCaptureKind
  text: string
  audioBase64?: string
  mimeType?: string
  durationMs?: number
  receivedAt: number
  clientLabel?: string
}

export interface PhoneCompanionServerOptions {
  port?: number
  hostOverride?: string
  onCapture: (capture: PhoneCapturePayload) => Promise<void> | void
  now?: () => number
}

export interface LanInjectedResponse {
  status: number
  headers: Record<string, string>
  body: string
  json<T = unknown>(): T
}

interface SessionRecord {
  token: string
  clientLabel: string
  pairedAt: number
  lastSeenAt: number
}

function closeServer(srv: Server): Promise<void> {
  return new Promise<void>((resolve) => srv.close(() => resolve()))
}

function detectLanIp(): string {
  const nets = networkInterfaces()
  for (const entries of Object.values(nets)) {
    if (!entries) continue
    for (const addr of entries) {
      if (addr.family === 'IPv4' && !addr.internal) return addr.address
    }
  }
  return '127.0.0.1'
}

function safeEqual(a: string, b: string): boolean {
  if (!a || !b) return false
  const ha = createHash('sha256').update(a, 'utf8').digest()
  const hb = createHash('sha256').update(b, 'utf8').digest()
  return timingSafeEqual(ha, hb)
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!header) return out
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const key = part.slice(0, eq).trim()
    const rawVal = part.slice(eq + 1).trim()
    if (!key) continue
    try {
      out[key] = decodeURIComponent(rawVal)
    } catch {
      out[key] = rawVal
    }
  }
  return out
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown, extraHeaders?: Record<string, string>): void {
  const payload = JSON.stringify(body)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
    ...extraHeaders
  })
  res.end(payload)
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        reject(new Error('payload_too_large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8')
        resolve(raw.trim() ? JSON.parse(raw) : {})
      } catch {
        reject(new Error('invalid_json'))
      }
    })
    req.on('error', reject)
  })
}

export class PhoneCompanionLanServer {
  private state: LanServerState = { kind: 'stopped' }
  private generation = 0
  private readonly requestedPort: number
  private readonly hostOverride?: string
  private readonly onCapture: (capture: PhoneCapturePayload) => Promise<void> | void
  private readonly nowFn: () => number
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly pinFailures = new Map<string, number[]>()
  private readonly recentCaptures: PhoneCaptureItem[] = []
  private readonly mobileHtml = buildMobileHtml()

  constructor(options: PhoneCompanionServerOptions) {
    this.requestedPort = options.port ?? 0
    this.hostOverride = options.hostOverride
    this.onCapture = options.onCapture
    this.nowFn = options.now ?? Date.now
  }

  private generatePin(): string {
    return String(randomInt(100000, 1000000))
  }

  private buildUrl(lanHost: string, boundPort: number): string {
    return boundPort > 0 && lanHost ? `http://${lanHost}:${boundPort}/` : ''
  }

  getUrl(): string {
    return this.state.kind === 'running' ? this.buildUrl(this.state.lanHost, this.state.boundPort) : ''
  }

  getStatus(): PhoneCompanionStatus {
    if (this.state.kind !== 'running') {
      return {
        enabled: false,
        url: '',
        pairingPin: '',
        qrSvg: '',
        connectedClients: 0,
        recentCaptures: [...this.recentCaptures]
      }
    }
    return {
      enabled: true,
      url: this.getUrl(),
      pairingPin: this.state.pairingPin,
      qrSvg: this.state.qrSvg,
      connectedClients: this.sessions.size,
      recentCaptures: [...this.recentCaptures]
    }
  }

  async start(portOverride?: number): Promise<PhoneCompanionStatus> {
    if (this.state.kind === 'running') return this.getStatus()
    if (this.state.kind === 'starting') return this.state.promise
    if (this.state.kind === 'stopping') {
      await this.state.promise
      return this.start(portOverride)
    }

    const myGen = ++this.generation
    const lanHost = this.hostOverride ?? detectLanIp()
    const pairingPin = this.generatePin()
    const targetPort = portOverride ?? this.requestedPort

    const startPromise = (async (): Promise<PhoneCompanionStatus> => {
      const srv = createServer((req, res) => {
        void this.handleRequest(req, res)
      })
      try {
        await new Promise<void>((resolve, reject) => {
          const onError = (err: Error) => {
            srv.off('listening', onListening)
            reject(err)
          }
          const onListening = () => {
            srv.off('error', onError)
            resolve()
          }
          srv.once('error', onError)
          srv.once('listening', onListening)
          srv.listen(targetPort, BIND_HOST)
        })
      } catch (err) {
        if (this.state.kind === 'starting' && this.state.generation === myGen) {
          this.state = { kind: 'stopped' }
        }
        throw err
      }

      if (this.state.kind !== 'starting' || this.state.generation !== myGen) {
        await closeServer(srv)
        return this.getStatus()
      }

      const addr = srv.address() as AddressInfo | null
      const boundPort = addr?.port ?? targetPort
      const url = this.buildUrl(lanHost, boundPort)
      const qrSvg = url ? generateQrSvg(`${url}?pin=${pairingPin}`) : ''
      this.state = {
        kind: 'running',
        server: srv,
        boundPort,
        lanHost,
        pairingPin,
        qrSvg,
        generation: myGen
      }
      return this.getStatus()
    })()

    this.state = { kind: 'starting', promise: startPromise, generation: myGen }
    return startPromise
  }

  async stop(): Promise<PhoneCompanionStatus> {
    if (this.state.kind === 'stopped') return this.getStatus()
    if (this.state.kind === 'stopping') return this.state.promise

    const prev = this.state
    const myGen = ++this.generation
    this.sessions.clear()
    this.pinFailures.clear()

    const stopPromise = (async (): Promise<PhoneCompanionStatus> => {
      if (prev.kind === 'starting') {
        await prev.promise.catch(() => undefined)
      } else if (prev.kind === 'running') {
        await closeServer(prev.server)
      }
      if (this.state.kind === 'stopping' && this.state.generation === myGen) {
        this.state = { kind: 'stopped' }
      }
      return this.getStatus()
    })()

    this.state = { kind: 'stopping', promise: stopPromise, generation: myGen }
    return stopPromise
  }

  rotatePin(): PhoneCompanionStatus {
    if (this.state.kind !== 'running') return this.getStatus()
    this.sessions.clear()
    this.pinFailures.clear()
    const pairingPin = this.generatePin()
    const url = this.buildUrl(this.state.lanHost, this.state.boundPort)
    const qrSvg = url ? generateQrSvg(`${url}?pin=${pairingPin}`) : ''
    this.state = { ...this.state, pairingPin, qrSvg }
    return this.getStatus()
  }

  /** In-process request dispatch for hermetic testing without opening a client socket. */
  async inject(reqInit: {
    method: string
    path: string
    headers?: Record<string, string>
    body?: string
    remoteAddress?: string
  }): Promise<LanInjectedResponse> {
    const lowerHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(reqInit.headers ?? {})) lowerHeaders[k.toLowerCase()] = v
    const stream = Readable.from(reqInit.body ? [Buffer.from(reqInit.body, 'utf8')] : [])
    const fakeReq = Object.assign(stream, {
      method: reqInit.method,
      url: reqInit.path,
      headers: lowerHeaders,
      socket: { remoteAddress: reqInit.remoteAddress ?? '127.0.0.1' }
    }) as unknown as IncomingMessage

    let status = 200
    const resHeaders: Record<string, string> = {}
    let responseBody = ''
    await new Promise<void>((resolve) => {
      const fakeRes = {
        writeHead(code: number, headers?: Record<string, string | number>) {
          status = code
          if (headers) {
            for (const [k, v] of Object.entries(headers)) resHeaders[k.toLowerCase()] = String(v)
          }
          return fakeRes
        },
        end(chunk?: string | Buffer) {
          if (chunk) responseBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk
          resolve()
        }
      } as unknown as ServerResponse
      void this.handleRequest(fakeReq, fakeRes)
    })

    return { status, headers: resHeaders, body: responseBody, json: <T = unknown>() => JSON.parse(responseBody) as T }
  }

  private evictStaleSessions(now: number): void {
    for (const [token, session] of this.sessions) {
      if (now - session.lastSeenAt > SESSION_TTL_MS) {
        this.sessions.delete(token)
      }
    }
    while (this.sessions.size > MAX_SESSIONS) {
      const oldest = this.sessions.keys().next().value
      if (oldest === undefined) break
      this.sessions.delete(oldest)
    }
  }

  private isPinRateLimited(ip: string, now: number): boolean {
    const recent = (this.pinFailures.get(ip) ?? []).filter((ts) => now - ts < PIN_RATE_LIMIT_WINDOW_MS)
    if (recent.length === 0) {
      this.pinFailures.delete(ip)
      return false
    }
    this.pinFailures.set(ip, recent)
    return recent.length >= PIN_RATE_LIMIT_MAX_FAILURES
  }

  private recordPinFailure(ip: string, now: number): void {
    const recent = (this.pinFailures.get(ip) ?? []).filter((ts) => now - ts < PIN_RATE_LIMIT_WINDOW_MS)
    recent.push(now)
    this.pinFailures.delete(ip)
    this.pinFailures.set(ip, recent)
    while (this.pinFailures.size > MAX_RATE_LIMIT_IPS) {
      const oldest = this.pinFailures.keys().next().value
      if (oldest === undefined) break
      this.pinFailures.delete(oldest)
    }
  }

  private authenticate(req: IncomingMessage): SessionRecord | null {
    const now = this.nowFn()
    this.evictStaleSessions(now)
    const cookies = parseCookies(req.headers.cookie)
    const authHeader = req.headers.authorization
    const bearer = authHeader && /^Bearer\s+(\S+)$/i.exec(authHeader.trim())?.[1]
    const presented = bearer || cookies[COOKIE_NAME]
    if (!presented) return null
    for (const [token, session] of this.sessions.entries()) {
      if (safeEqual(presented, token)) {
        session.lastSeenAt = now
        this.sessions.delete(token)
        this.sessions.set(token, session)
        return session
      }
    }
    return null
  }

  private isActiveGeneration(reqGen: number): boolean {
    return this.state.kind === 'running' && this.state.generation === reqGen
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (this.state.kind !== 'running') {
        sendJson(res, 503, { ok: false, error: 'server_stopped' })
        return
      }
      const reqGen = this.state.generation
      const lanHost = this.state.lanHost
      let url: URL
      try {
        url = new URL(req.url ?? '/', `http://${lanHost || '127.0.0.1'}`)
      } catch {
        sendJson(res, 400, { ok: false, error: 'bad_request' })
        return
      }

      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(this.mobileHtml)
        return
      }
      if (req.method === 'POST' && url.pathname === '/api/pair') {
        await this.handlePair(req, res, reqGen)
        return
      }
      const session = this.authenticate(req)
      if (!session) {
        sendJson(res, 401, { ok: false, error: 'pairing_required' })
        return
      }
      if (req.method === 'GET' && url.pathname === '/api/status') {
        sendJson(res, 200, { ok: true, connectedClients: this.sessions.size, recentCaptures: this.recentCaptures })
        return
      }
      if (req.method === 'POST' && url.pathname === '/api/capture') {
        await this.handleCapture(req, res, session, reqGen)
        return
      }
      sendJson(res, 404, { ok: false, error: 'not_found' })
    } catch {
      sendJson(res, 400, { ok: false, error: 'bad_request' })
    }
  }

  private async handlePair(req: IncomingMessage, res: ServerResponse, reqGen: number): Promise<void> {
    const ip = req.socket?.remoteAddress || 'unknown'
    const now = this.nowFn()
    if (this.isPinRateLimited(ip, now)) {
      sendJson(res, 429, { ok: false, error: 'too_many_attempts' })
      return
    }
    let body: unknown
    try {
      body = await readJsonBody(req)
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid_json' })
      return
    }
    if (!this.isActiveGeneration(reqGen) || this.state.kind !== 'running') {
      sendJson(res, 503, { ok: false, error: 'server_stopped' })
      return
    }
    const postNow = this.nowFn()
    if (this.isPinRateLimited(ip, postNow)) {
      sendJson(res, 429, { ok: false, error: 'too_many_attempts' })
      return
    }
    const rec = (body && typeof body === 'object' ? body : {}) as { pin?: unknown; clientLabel?: unknown }
    const pin = typeof rec.pin === 'string' ? rec.pin.trim() : ''
    if (!safeEqual(pin, this.state.pairingPin)) {
      this.recordPinFailure(ip, postNow)
      sendJson(res, 403, { ok: false, error: 'invalid_pin' })
      return
    }
    this.pinFailures.delete(ip)
    const token = randomBytes(32).toString('hex')
    const clientLabel = typeof rec.clientLabel === 'string' ? rec.clientLabel.slice(0, 80) : 'Phone'
    this.evictStaleSessions(postNow)
    while (this.sessions.size >= MAX_SESSIONS) {
      const oldest = this.sessions.keys().next().value
      if (oldest === undefined) break
      this.sessions.delete(oldest)
    }
    this.sessions.set(token, { token, clientLabel, pairedAt: postNow, lastSeenAt: postNow })
    sendJson(
      res,
      200,
      { ok: true, token },
      { 'Set-Cookie': `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/` }
    )
  }

  private async handleCapture(
    req: IncomingMessage,
    res: ServerResponse,
    session: SessionRecord,
    reqGen: number
  ): Promise<void> {
    let body: unknown
    try {
      body = await readJsonBody(req)
    } catch (err) {
      const code = err instanceof Error && err.message === 'payload_too_large' ? 413 : 400
      sendJson(res, code, { ok: false, error: 'invalid_payload' })
      return
    }
    if (!this.isActiveGeneration(reqGen)) {
      sendJson(res, 503, { ok: false, error: 'server_stopped' })
      return
    }
    const rec = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
    const kind: PhoneCaptureKind = rec.kind === 'memo' ? 'memo' : 'dictation'
    const text = typeof rec.text === 'string' ? rec.text.slice(0, 20000) : ''
    const audioBase64 = typeof rec.audioBase64 === 'string' ? rec.audioBase64 : undefined
    const mimeType = typeof rec.mimeType === 'string' ? rec.mimeType.slice(0, 64) : undefined
    const durationMs =
      typeof rec.durationMs === 'number' && Number.isFinite(rec.durationMs) && rec.durationMs >= 0
        ? Math.round(rec.durationMs)
        : undefined

    // Nothing turns a recording into text, so one that came without words is not kept: the phone must hear that.
    if (!text.trim()) {
      sendJson(res, audioBase64 ? 422 : 400, { ok: false, error: audioBase64 ? 'no_words' : 'empty_capture' })
      return
    }

    const receivedAt = this.nowFn()
    const id = `pc_${randomUUID().replace(/-/g, '').slice(0, 12)}`
    const baseItem: PhoneCaptureItem = {
      id,
      kind,
      text,
      ...(durationMs !== undefined ? { durationMs } : {}),
      receivedAt,
      clientLabel: session.clientLabel
    }
    try {
      await this.onCapture({
        ...baseItem,
        ...(audioBase64 ? { audioBase64 } : {}),
        ...(mimeType ? { mimeType } : {})
      })
    } catch {
      sendJson(res, 500, { ok: false, error: 'not_saved' })
      return
    }
    if (!this.isActiveGeneration(reqGen)) {
      sendJson(res, 503, { ok: false, error: 'server_stopped' })
      return
    }
    this.recentCaptures.unshift(baseItem)
    if (this.recentCaptures.length > MAX_RECENT_CAPTURES) this.recentCaptures.length = MAX_RECENT_CAPTURES
    sendJson(res, 200, { ok: true, id })
  }
}
