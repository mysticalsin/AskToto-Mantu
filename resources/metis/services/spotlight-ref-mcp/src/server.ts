import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult
} from '@modelcontextprotocol/sdk/types.js'
import { DataFileError, assertDataPath, createFileSource } from './file-source'
import { TOOLS, createHandlers, type ToolResult } from './tools'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDirOf = (): string => path.dirname(fileURLToPath(import.meta.url))

/** `SPOTLIGHT_REF_DATA` when it is set, otherwise `data/references.json` beside this script. */
export function resolveDataFile(env: NodeJS.ProcessEnv, scriptDir: string): string {
  const raw = env.SPOTLIGHT_REF_DATA
  if (typeof raw === 'string' && raw.trim().length > 0) return assertDataPath(raw)
  return path.join(scriptDir, 'data', 'references.json')
}

function fail(message: string): never {
  process.stderr.write(`spotlight-ref: ${message}\n`)
  process.exit(2)
}

export async function start(env: NodeJS.ProcessEnv = process.env, scriptDir = scriptDirOf()): Promise<void> {
  let loaded: ReturnType<typeof createFileSource>
  try {
    loaded = createFileSource(resolveDataFile(env, scriptDir), (line) => {
      process.stderr.write(`${line}\n`)
    })
  } catch (err) {
    fail(err instanceof DataFileError ? err.message : 'refused: data file unreadable')
  }
  process.stderr.write(`spotlight-ref: ready rows=${loaded.loaded}\n`)
  const handlers = createHandlers(loaded.source)
  const server = new Server(
    { name: 'spotlight-ref', version: '1.0.0' },
    {
      capabilities: { tools: {} },
      instructions: 'Read-only search over a local reference file. No network and no writes.'
    }
  )
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }))
  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const started = Date.now()
    const name = request.params.name
    const handler = handlersOf(name, handlers)
    if (!handler) {
      process.stderr.write('spotlight-ref: call unknown\n')
      return callResult({ isError: true, content: [{ type: 'text', text: 'unknown tool' }] })
    }
    try {
      const result = await handler(request.params.arguments ?? {})
      const ok = result.isError ? 0 : 1
      process.stderr.write(`spotlight-ref: call tool=${name} ok=${ok} ms=${Date.now() - started}\n`)
      return callResult(result)
    } catch {
      process.stderr.write(`spotlight-ref: call tool=${name} ok=0 ms=${Date.now() - started}\n`)
      return callResult({ isError: true, content: [{ type: 'text', text: 'invalid arguments' }] })
    }
  })
  const transport = new StdioServerTransport()
  await server.connect(transport)
  let stopping = false
  const shutdown = (): void => {
    if (stopping) return
    stopping = true
    void server.close().finally(() => process.exit(0))
  }
  process.stdin.on('end', shutdown)
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

function callResult(result: ToolResult): CallToolResult {
  return {
    content: result.content.map((part) => ({ type: 'text', text: part.text })),
    ...(result.isError ? { isError: true } : {})
  }
}

function handlersOf(
  name: string,
  handlers: ReturnType<typeof createHandlers>
): ((args: unknown) => Promise<ToolResult>) | null {
  if (name === 'search_references') return handlers.search_references
  if (name === 'get_reference') return handlers.get_reference
  return null
}

function isDirectRun(): boolean {
  const arg = process.argv[1]
  if (!arg) return false
  try {
    return path.resolve(arg) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

if (isDirectRun()) {
  void start().catch(() => fail('refused: startup failed'))
}
