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
    out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim())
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
  private server: Server | null = null
  private boundPort = 0
  private lanHost = ''
  private pairingPin = ''
  private qrSvg = ''
  private readonly requestedPort: number
  private readonly hostOverride?: string
  private readonly onCapture: (capture: PhoneCapturePayload) => Promise<void> | void
  private readonly nowFn: () => number
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly recentCaptures: PhoneCaptureItem[] = []
  private readonly mobileHtml = buildMobileHtml()

  constructor(options: PhoneCompanionServerOptions) {
    this.requestedPort = options.port ?? 0
    this.hostOverride = options.hostOverride
    this.onCapture = options.onCapture
    this.nowFn = options.now ?? Date.now
  }

  private generatePin(): string { return String(randomInt(100000, 1000000)) }

  private refreshQr(): void {
    const url = this.getUrl()
    this.qrSvg = url ? generateQrSvg(`${url}?pin=${this.pairingPin}`) : ''
  }

  getUrl(): string { return this.boundPort > 0 && this.lanHost ? `http://${this.lanHost}:${this.boundPort}/` : '' }

  getStatus(): PhoneCompanionStatus {
    return {
      enabled: this.server !== null,
      url: this.getUrl(),
      pairingPin: this.pairingPin,
      qrSvg: this.qrSvg,
      connectedClients: this.sessions.size,
      recentCaptures: [...this.recentCaptures]
    }
  }

  async start(portOverride?: number): Promise<PhoneCompanionStatus> {
    if (this.server) return this.getStatus()
    this.lanHost = this.hostOverride ?? detectLanIp()
    this.pairingPin = this.generatePin()
    const targetPort = portOverride ?? this.requestedPort

    const srv = createServer((req, res) => { void this.handleRequest(req, res) })
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => { srv.off('listening', onListening); reject(err) }
      const onListening = () => { srv.off('error', onError); resolve() }
      srv.once('error', onError)
      srv.once('listening', onListening)
      srv.listen(targetPort, BIND_HOST)
    })

    const addr = srv.address() as AddressInfo | null
    this.server = srv
    this.boundPort = addr?.port ?? targetPort
    this.refreshQr()
    return this.getStatus()
  }

  async stop(): Promise<PhoneCompanionStatus> {
    const srv = this.server
    this.server = null
    this.boundPort = 0
    this.pairingPin = ''
    this.qrSvg = ''
    this.sessions.clear()
    if (srv) await new Promise<void>((resolve) => srv.close(() => resolve()))
    return this.getStatus()
  }

  rotatePin(): PhoneCompanionStatus {
    if (!this.server) return this.getStatus()
    this.sessions.clear()
    this.pairingPin = this.generatePin()
    this.refreshQr()
    return this.getStatus()
  }

  /** In-process request dispatch for hermetic testing without opening a client socket. */
  async inject(reqInit: {
    method: string
    path: string
    headers?: Record<string, string>
    body?: string
  }): Promise<LanInjectedResponse> {
    const lowerHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(reqInit.headers ?? {})) lowerHeaders[k.toLowerCase()] = v
    const stream = Readable.from(reqInit.body ? [Buffer.from(reqInit.body, 'utf8')] : [])
    const fakeReq = Object.assign(stream, {
      method: reqInit.method,
      url: reqInit.path,
      headers: lowerHeaders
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

  private authenticate(req: IncomingMessage): SessionRecord | null {
    const cookies = parseCookies(req.headers.cookie)
    const authHeader = req.headers.authorization
    const bearer = authHeader && /^Bearer\s+(\S+)$/i.exec(authHeader.trim())?.[1]
    const presented = bearer || cookies[COOKIE_NAME]
    if (!presented) return null
    for (const [token, session] of this.sessions.entries()) {
      if (safeEqual(presented, token)) return session
    }
    return null
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${this.lanHost || '127.0.0.1'}`)

    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(this.mobileHtml)
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/pair') {
      await this.handlePair(req, res)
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
      await this.handleCapture(req, res, session)
      return
    }
    sendJson(res, 404, { ok: false, error: 'not_found' })
  }

  private async handlePair(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: unknown
    try {
      body = await readJsonBody(req)
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid_json' })
      return
    }
    const rec = (body && typeof body === 'object' ? body : {}) as { pin?: unknown; clientLabel?: unknown }
    const pin = typeof rec.pin === 'string' ? rec.pin.trim() : ''
    if (!safeEqual(pin, this.pairingPin)) {
      sendJson(res, 403, { ok: false, error: 'invalid_pin' })
      return
    }
    const token = randomBytes(32).toString('hex')
    const clientLabel = typeof rec.clientLabel === 'string' ? rec.clientLabel.slice(0, 80) : 'Phone'
    this.sessions.set(token, { token, clientLabel, pairedAt: this.nowFn() })
    sendJson(
      res,
      200,
      { ok: true, token },
      { 'Set-Cookie': `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/` }
    )
  }

  private async handleCapture(req: IncomingMessage, res: ServerResponse, session: SessionRecord): Promise<void> {
    let body: unknown
    try {
      body = await readJsonBody(req)
    } catch (err) {
      const code = err instanceof Error && err.message === 'payload_too_large' ? 413 : 400
      sendJson(res, code, { ok: false, error: 'invalid_payload' })
      return
    }
    const rec = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
    const kind: PhoneCaptureKind = rec.kind === 'memo' ? 'memo' : 'dictation'
    const text = typeof rec.text === 'string' ? rec.text.slice(0, 20000) : ''
    const audioBase64 = typeof rec.audioBase64 === 'string' ? rec.audioBase64 : undefined
    const mimeType = typeof rec.mimeType === 'string' ? rec.mimeType.slice(0, 64) : undefined
    const durationMs = typeof rec.durationMs === 'number' && Number.isFinite(rec.durationMs) && rec.durationMs >= 0
      ? Math.round(rec.durationMs)
      : undefined

    if (!text.trim() && !audioBase64) {
      sendJson(res, 400, { ok: false, error: 'empty_capture' })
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
    await this.onCapture({
      ...baseItem,
      ...(audioBase64 ? { audioBase64 } : {}),
      ...(mimeType ? { mimeType } : {})
    })
    this.recentCaptures.unshift(baseItem)
    if (this.recentCaptures.length > MAX_RECENT_CAPTURES) this.recentCaptures.length = MAX_RECENT_CAPTURES
    sendJson(res, 200, { ok: true, id })
  }
}
