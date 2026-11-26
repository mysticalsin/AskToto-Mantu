import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FakeGraphRequest {
  method: string
  url: string
  authorization: string | undefined
}

export interface FakeGraphReply {
  status?: number
  headers?: Record<string, string>
  body?: unknown
  /** Raw body (overrides `body`). */
  raw?: string | Buffer
  /** Never answer (for timeout/abort tests). */
  hang?: boolean
}

/** Loopback stand-in for Microsoft Graph. Plain http on 127.0.0.1 only; it never leaves the machine. */
export class FakeGraphServer {
  requests: FakeGraphRequest[] = []
  /** Replies consumed in order; the last one repeats. */
  replies: FakeGraphReply[] = [{ body: { value: [] } }]
  private server: Server | null = null
  private sockets = new Set<import('node:net').Socket>()

  async start(): Promise<string> {
    this.server = createServer((req, res) => this.handle(req, res))
    this.server.on('connection', (s) => {
      this.sockets.add(s)
      s.on('close', () => this.sockets.delete(s))
    })
    await new Promise<void>((r) => this.server?.listen(0, '127.0.0.1', r))
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy()
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()))
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    this.requests.push({
      method: req.method ?? '',
      url: req.url ?? '',
      authorization: req.headers.authorization
    })
    const idx = Math.min(this.requests.length - 1, this.replies.length - 1)
    const reply = this.replies[idx]
    if (reply.hang) return
    const payload = reply.raw ?? JSON.stringify(reply.body ?? {})
    res.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...(reply.headers ?? {}) })
    res.end(payload)
  }
}
