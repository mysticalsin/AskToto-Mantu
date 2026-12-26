import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'

export const DEFAULT_LOCAL_MCP_PORT = 19224
const LOOPBACK_HOST = '127.0.0.1'
const MAX_BODY_BYTES = 256 * 1024

export interface LocalMcpProviders {
  search_meetings(args: { query: string; limit?: number }): Promise<unknown> | unknown
  get_meeting(args: { id: string }): Promise<unknown> | unknown
  list_dictations(args: { limit?: number }): Promise<unknown> | unknown
  list_memos(args: { limit?: number }): Promise<unknown> | unknown
  get_daily_digest(args: { date?: string }): Promise<unknown> | unknown
  search_brain(args: { query: string; limit?: number }): Promise<unknown> | unknown
  get_person_brief(args: { name: string }): Promise<unknown> | unknown
  list_commitments(args: { status?: string; limit?: number }): Promise<unknown> | unknown
}

export type LocalMcpToolName = keyof LocalMcpProviders

interface ToolDescriptor {
  name: LocalMcpToolName
  description: string
  inputSchema: Record<string, unknown>
}

const schemaObj = (properties: Record<string, unknown>, required?: string[]): Record<string, unknown> => ({
  type: 'object',
  properties,
  ...(required ? { required } : {})
})

export const LOCAL_MCP_TOOLS: readonly ToolDescriptor[] = [
  {
    name: 'search_meetings',
    description: 'Search local Metis meeting transcripts and recaps by keyword.',
    inputSchema: schemaObj({ query: { type: 'string' }, limit: { type: 'number' } }, ['query'])
  },
  {
    name: 'get_meeting',
    description: 'Fetch a single Metis meeting record by id.',
    inputSchema: schemaObj({ id: { type: 'string' } }, ['id'])
  },
  {
    name: 'list_dictations',
    description: 'List recent Metis dictation entries.',
    inputSchema: schemaObj({ limit: { type: 'number' } })
  },
  {
    name: 'list_memos',
    description: 'List recent Metis voice memos.',
    inputSchema: schemaObj({ limit: { type: 'number' } })
  },
  {
    name: 'get_daily_digest',
    description: 'Get the Metis daily work digest for a given ISO date (default today).',
    inputSchema: schemaObj({ date: { type: 'string' } })
  },
  {
    name: 'search_brain',
    description: 'Search entities and notes in the local Metis Brain index.',
    inputSchema: schemaObj({ query: { type: 'string' }, limit: { type: 'number' } }, ['query'])
  },
  {
    name: 'get_person_brief',
    description:
      'Retrieve a read-only summary brief for a person from Metis Brain. Several matching names are listed, none is picked.',
    inputSchema: schemaObj({ name: { type: 'string' } }, ['name'])
  },
  {
    name: 'list_commitments',
    description: 'List tracked action items and commitments extracted from meetings.',
    inputSchema: schemaObj({ status: { type: 'string' }, limit: { type: 'number' } })
  }
]

const TOOL_NAMES = new Set<string>(LOCAL_MCP_TOOLS.map((t) => t.name))

export interface LocalMcpServerOptions {
  port?: number
  providers: LocalMcpProviders
  tokenGenerator?: () => string
}

export interface InjectedResponse {
  status: number
  headers: Record<string, string>
  body: string
  json<T = unknown>(): T
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

export function verifyBearerToken(headerValue: string | undefined, expectedToken: string): boolean {
  if (!headerValue || !expectedToken) return false
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim())
  if (!match) return false
  return timingSafeEqual(sha256(match[1]), sha256(expectedToken))
}

export function formatTokenPreview(token: string): string {
  if (!token) return ''
  if (token.length <= 10) return '****'
  return `${token.slice(0, 4)}...${token.slice(-4)}`
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload)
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

export type McpServerState =
  | { kind: 'stopped' }
  | { kind: 'starting'; promise: Promise<{ url: string; port: number; tokenPreview: string }>; generation: number }
  | { kind: 'running'; server: Server; boundPort: number; token: string; generation: number }
  | { kind: 'stopping'; promise: Promise<void>; generation: number }

function parseLimit(raw: unknown): number | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN
  return Number.isInteger(n) && n > 0 && n <= 200 ? n : undefined
}

function closeServer(srv: Server): Promise<void> {
  return new Promise<void>((resolve) => srv.close(() => resolve()))
}

function decodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw)
  } catch {
    return null
  }
}

export class LocalMcpServer {
  private state: McpServerState = { kind: 'stopped' }
  private generation = 0
  private readonly requestedPort: number
  private readonly providers: LocalMcpProviders
  private readonly tokenGenerator: () => string

  constructor(options: LocalMcpServerOptions) {
    this.requestedPort = options.port ?? DEFAULT_LOCAL_MCP_PORT
    this.providers = options.providers
    this.tokenGenerator = options.tokenGenerator ?? (() => randomBytes(32).toString('hex'))
  }

  isRunning(): boolean {
    return this.state.kind === 'running'
  }
  getPort(): number {
    return this.state.kind === 'running' ? this.state.boundPort : 0
  }
  getUrl(): string {
    return this.state.kind === 'running' && this.state.boundPort > 0
      ? `http://${LOOPBACK_HOST}:${this.state.boundPort}/mcp`
      : ''
  }
  getToken(): string {
    return this.state.kind === 'running' ? this.state.token : ''
  }
  getTokenPreview(): string {
    return formatTokenPreview(this.getToken())
  }

  async start(portOverride?: number): Promise<{ url: string; port: number; tokenPreview: string }> {
    if (this.state.kind === 'running') {
      return { url: this.getUrl(), port: this.state.boundPort, tokenPreview: this.getTokenPreview() }
    }
    if (this.state.kind === 'starting') return this.state.promise
    if (this.state.kind === 'stopping') {
      await this.state.promise
      return this.start(portOverride)
    }

    const myGen = ++this.generation
    const targetPort = portOverride ?? this.requestedPort

    const startPromise = (async (): Promise<{ url: string; port: number; tokenPreview: string }> => {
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
          srv.listen(targetPort, LOOPBACK_HOST)
        })
      } catch (err) {
        if (this.state.kind === 'starting' && this.state.generation === myGen) {
          this.state = { kind: 'stopped' }
        }
        throw err
      }

      if (this.state.kind !== 'starting' || this.state.generation !== myGen) {
        await closeServer(srv)
        return { url: this.getUrl(), port: this.getPort(), tokenPreview: this.getTokenPreview() }
      }

      const addr = srv.address() as AddressInfo | null
      const boundPort = addr?.port ?? targetPort
      // Commit token only upon entering running state so a failed start never exposes an active token.
      const token = this.tokenGenerator()
      this.state = { kind: 'running', server: srv, boundPort, token, generation: myGen }
      return { url: this.getUrl(), port: boundPort, tokenPreview: formatTokenPreview(token) }
    })()

    this.state = { kind: 'starting', promise: startPromise, generation: myGen }
    return startPromise
  }

  async stop(): Promise<void> {
    if (this.state.kind === 'stopped') return
    if (this.state.kind === 'stopping') return this.state.promise

    const prev = this.state
    const myGen = ++this.generation
    const stopPromise = (async (): Promise<void> => {
      if (prev.kind === 'starting') {
        await prev.promise.catch(() => undefined)
      } else if (prev.kind === 'running') {
        await closeServer(prev.server)
      }
      if (this.state.kind === 'stopping' && this.state.generation === myGen) {
        this.state = { kind: 'stopped' }
      }
    })()

    this.state = { kind: 'stopping', promise: stopPromise, generation: myGen }
    return stopPromise
  }

  /** In-process request dispatch for hermetic testing without opening a client socket. */
  async inject(reqInit: {
    method: string
    path: string
    headers?: Record<string, string>
    body?: string
  }): Promise<InjectedResponse> {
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

    return {
      status,
      headers: resHeaders,
      body: responseBody,
      json: <T = unknown>() => JSON.parse(responseBody) as T
    }
  }

  private async invokeTool(name: LocalMcpToolName, args: Record<string, unknown>): Promise<unknown> {
    const str = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : '')
    const optStr = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : undefined)
    const limit = parseLimit(args['limit'])
    switch (name) {
      case 'search_meetings':
        return this.providers.search_meetings({ query: str('query'), limit })
      case 'get_meeting':
        return this.providers.get_meeting({ id: str('id') })
      case 'list_dictations':
        return this.providers.list_dictations({ limit })
      case 'list_memos':
        return this.providers.list_memos({ limit })
      case 'get_daily_digest':
        return this.providers.get_daily_digest({ date: optStr('date') })
      case 'search_brain':
        return this.providers.search_brain({ query: str('query'), limit })
      case 'get_person_brief':
        return this.providers.get_person_brief({ name: str('name') })
      case 'list_commitments':
        return this.providers.list_commitments({ status: optStr('status'), limit })
    }
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const token = this.getToken()
      if (!verifyBearerToken(req.headers.authorization, token)) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      let url: URL
      try {
        url = new URL(req.url ?? '/', `http://${LOOPBACK_HOST}`)
      } catch {
        sendJson(res, 400, { error: 'bad_request' })
        return
      }
      if (req.method === 'POST' && url.pathname === '/mcp') {
        await this.handleJsonRpc(req, res)
        return
      }
      if (req.method === 'GET' && url.pathname.startsWith('/api/')) {
        await this.handleRestRead(url, res)
        return
      }
      sendJson(res, 404, { error: 'not_found' })
    } catch {
      sendJson(res, 400, { error: 'bad_request' })
    }
  }

  private async handleJsonRpc(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let payload: unknown
    try {
      payload = await readJsonBody(req)
    } catch (err) {
      const code = err instanceof Error && err.message === 'payload_too_large' ? 413 : 400
      sendJson(res, code, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }
    const rpc = (payload && typeof payload === 'object' ? payload : null) as {
      jsonrpc?: unknown
      id?: string | number | null
      method?: unknown
      params?: unknown
    } | null
    if (!rpc || rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') {
      sendJson(res, 400, { jsonrpc: '2.0', id: rpc?.id ?? null, error: { code: -32600, message: 'Invalid Request' } })
      return
    }
    const id = rpc.id ?? null
    if (rpc.method === 'notifications/initialized') {
      res.writeHead(202)
      res.end()
      return
    }
    if (rpc.method === 'initialize') {
      sendJson(res, 200, {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'metis-local-mcp', version: '1.0.0' }
        }
      })
      return
    }
    if (rpc.method === 'tools/list') {
      sendJson(res, 200, { jsonrpc: '2.0', id, result: { tools: LOCAL_MCP_TOOLS } })
      return
    }
    if (rpc.method === 'tools/call') {
      const params = (rpc.params && typeof rpc.params === 'object' ? rpc.params : {}) as {
        name?: unknown
        arguments?: unknown
      }
      const toolName = typeof params.name === 'string' ? params.name : ''
      if (!TOOL_NAMES.has(toolName)) {
        sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${toolName}` } })
        return
      }
      const args =
        params.arguments && typeof params.arguments === 'object' ? (params.arguments as Record<string, unknown>) : {}
      try {
        const result = await this.invokeTool(toolName as LocalMcpToolName, args)
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify(result ?? null) }], isError: false }
        })
      } catch {
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: 'Tool execution failed' }], isError: true }
        })
      }
      return
    }
    sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
  }

  private async handleRestRead(url: URL, res: ServerResponse): Promise<void> {
    try {
      const p = url.pathname
      const q = url.searchParams
      const limit = parseLimit(q.get('limit'))
      if (p === '/api/health') return sendJson(res, 200, { ok: true, server: 'metis-local-mcp' })
      if (p === '/api/tools') return sendJson(res, 200, { tools: LOCAL_MCP_TOOLS })
      if (p === '/api/meetings')
        return sendJson(res, 200, { data: await this.providers.search_meetings({ query: q.get('q') ?? '', limit }) })
      if (p.startsWith('/api/meetings/')) {
        const id = decodeSegment(p.slice(14))
        if (id === null) return sendJson(res, 400, { error: 'bad_request' })
        return sendJson(res, 200, { data: await this.providers.get_meeting({ id }) })
      }
      if (p === '/api/dictations') return sendJson(res, 200, { data: await this.providers.list_dictations({ limit }) })
      if (p === '/api/memos') return sendJson(res, 200, { data: await this.providers.list_memos({ limit }) })
      if (p === '/api/daily-digest')
        return sendJson(res, 200, { data: await this.providers.get_daily_digest({ date: q.get('date') ?? undefined }) })
      if (p === '/api/brain')
        return sendJson(res, 200, { data: await this.providers.search_brain({ query: q.get('q') ?? '', limit }) })
      if (p.startsWith('/api/people/')) {
        const name = decodeSegment(p.slice(12))
        if (name === null) return sendJson(res, 400, { error: 'bad_request' })
        return sendJson(res, 200, { data: await this.providers.get_person_brief({ name }) })
      }
      if (p === '/api/commitments')
        return sendJson(res, 200, {
          data: await this.providers.list_commitments({ status: q.get('status') ?? undefined, limit })
        })
      sendJson(res, 404, { error: 'not_found' })
    } catch {
      sendJson(res, 500, { error: 'provider_failed' })
    }
  }
}
