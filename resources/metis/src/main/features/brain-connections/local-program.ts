/**
 * Confirmed local MCP programs, one per connection row id. A program starts on Connect, speaks MCP
 * on its pipes, and stops on Disconnect, on its own exit, or on app exit. Connecting one row never
 * touches another row's program. Boot and settings load do not spawn.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { setLocalProgramRunning } from '@shared/settings-migrations'
import { spawnStdio } from '../../infra/process/stdio-spawn'
import { killTree, StdioTransport, type StdioChild, type StdioSpawn } from '../custom-mcp'

const FIXED = 'Could not connect. Try again.'
const CALL_TIMEOUT_MS = 10_000
const ENV_KEYS = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE'] as const

type LiveChild = StdioChild & { kill?: (signal?: NodeJS.Signals) => boolean }

interface LiveSession {
  stop: () => void
  call: (tool: string, args: Record<string, unknown>) => Promise<{ ok: boolean; text?: string }>
}

const sessions = new Map<string, LiveSession>()
let exitHooked = false

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of ENV_KEYS) {
    const value = process.env[key]
    if (typeof value === 'string' && value) env[key] = value
  }
  return env
}

function textOf(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined
  const text = content
    .map((part) => {
      if (!part || typeof part !== 'object') return ''
      const value = (part as { text?: unknown }).text
      return typeof value === 'string' ? value : ''
    })
    .filter((part) => part.trim())
    .join('\n')
  return text || undefined
}

const defaultSpawn: StdioSpawn = (command, args, options) => spawnStdio(command, args, options) as unknown as StdioChild

export function isLocalProgramRunning(id: string): boolean {
  return sessions.has(id)
}

export function stopLocalProgram(id: string): void {
  const session = sessions.get(id)
  if (!session) return
  sessions.delete(id)
  setLocalProgramRunning(id, false)
  session.stop()
}

export function onLocalProgramExit(): void {
  for (const id of [...sessions.keys()]) stopLocalProgram(id)
}

function hookExit(): void {
  if (exitHooked) return
  exitHooked = true
  process.once('exit', onLocalProgramExit)
}

export async function openLocalProgram(
  id: string,
  argv: readonly string[],
  spawn?: StdioSpawn,
  onExit?: (id: string) => void
): Promise<{ ok: true; tools: string[] } | { ok: false; error: string }> {
  hookExit()
  const [command, ...args] = argv
  if (!command) return { ok: false, error: 'A local program needs one command and a short argument list.' }
  const run = spawn ?? defaultSpawn
  let child: LiveChild | null = null
  let stopped = false
  let gone: (() => void) | null = null
  const stopChild = (): void => {
    if (stopped) return
    stopped = true
    const current = child
    if (!current) return
    try {
      current.kill?.()
    } catch {
      /* The program has already gone. */
    }
    try {
      killTree(current)
    } catch {
      /* The program has already gone. */
    }
  }
  let rejectEarly: ((error: Error) => void) | null = null
  const lost = new Promise<never>((_, reject) => {
    rejectEarly = reject
  })
  void lost.catch(() => undefined)
  const fail = (message: string): void => {
    const reject = rejectEarly
    rejectEarly = null
    reject?.(new Error(message))
  }
  const transport = new StdioTransport({
    command,
    args,
    env: childEnv(),
    graceMs: 50,
    spawn: (file, fileArgs, options) => {
      const spawned = run(file, fileArgs, options) as LiveChild
      child = spawned
      spawned.on('error', () => fail('The local program failed to start.'))
      spawned.on('exit', () => {
        fail('The local program exited before it listed its tools.')
        gone?.()
      })
      return spawned
    },
    killTree: () => stopChild()
  })
  const client = new Client({ name: 'asktoto', version: '1.0.0' }, { capabilities: {} })
  const work = (async () => {
    await client.connect(transport, { timeout: CALL_TIMEOUT_MS })
    const listed = await client.listTools(undefined, { timeout: CALL_TIMEOUT_MS })
    return listed.tools.map((tool) => tool.name).filter((name): name is string => typeof name === 'string')
  })()
  void work.catch(() => undefined)
  try {
    const tools = await Promise.race([work, lost])
    rejectEarly = null
    const session: LiveSession = {
      stop: () => {
        stopChild()
        void client.close().catch(() => undefined)
      },
      call: async (tool, toolArgs) => {
        const result = (await client.callTool({ name: tool, arguments: toolArgs }, undefined, {
          timeout: CALL_TIMEOUT_MS
        })) as { isError?: boolean; content?: unknown }
        if (result.isError === true) return { ok: false }
        const text = textOf(result.content)
        return text ? { ok: true, text } : { ok: false }
      }
    }
    sessions.set(id, session)
    setLocalProgramRunning(id, true)
    // Its own exit, once. A stop removes the session first, so a stop is never reported as an exit.
    gone = () => {
      if (sessions.get(id) !== session) return
      sessions.delete(id)
      setLocalProgramRunning(id, false)
      stopped = true
      void client.close().catch(() => undefined)
      onExit?.(id)
    }
    return { ok: true, tools }
  } catch {
    rejectEarly = null
    stopChild()
    void client.close().catch(() => undefined)
    return { ok: false, error: FIXED }
  }
}

export async function readLocalProgram(
  id: string,
  tool: string,
  args: Record<string, string>
): Promise<{ ok: boolean; text?: string }> {
  const session = sessions.get(id)
  if (!session) return { ok: false }
  try {
    return await session.call(tool, args)
  } catch {
    return { ok: false }
  }
}
