/**
 * json-line-helper-host.ts: the only place the long-running computer-control helper (`metis-mac-helper ax-control`)
 * is spawned (G38, FF-10).
 *
 * One child, one request in flight, one reply line per request line, in order. Argv goes to the OS directly with no
 * shell; requests are written to the child's stdin (application text never appears in a process listing); stderr is
 * not piped. A reply that is too long, late or missing is not guessed at: a timeout, an oversize reply and a child that
 * exits all end the child, so every element token it held is gone with it. The child is started lazily by the first
 * `send` and never restarted on its own: bounded restarts, a receipt log and reconcile-before-replay belong to the
 * helper supervisor (G39), which sits above this host. `generation` counts spawns so an owner of tokens can see that
 * they died.
 *
 * No request or reply text is ever logged here.
 */
import { spawn, type SpawnOptions } from 'node:child_process'

/** The longest reply line accepted: a 300-node snapshot with fully clipped text is well under this. */
export const MAX_JSON_LINE_REPLY_CHARS = 2 * 1024 * 1024

export interface JsonLineHelperSpec {
  readonly command: string
  readonly args: readonly string[]
}

export type JsonLineSendResult =
  | { readonly kind: 'reply'; readonly line: string }
  /** No reply in time. The child was killed. Whatever the request asked for may or may not have happened. */
  | { readonly kind: 'timeout' }
  /** The child ended before replying, or its reply could not be accepted (too long). */
  | { readonly kind: 'exited' }
  /** Nothing was sent: no helper on this machine, the spawn failed, the host was stopped, or a request is in flight. */
  | { readonly kind: 'unavailable' }

export interface JsonLineHelperHost {
  /** Number of children started so far. Tokens issued under an earlier generation are dead. */
  readonly generation: number
  send(line: string, timeoutMs: number): Promise<JsonLineSendResult>
  /** Ends the child and settles an in-flight request as `exited`. Idempotent. A later `send` starts a new child. */
  stop(): void
}

/** The slice of ChildProcess this host uses, so tests can supply a fake. */
export interface JsonLineChild {
  readonly stdin: {
    write(data: string, callback?: (error?: Error | null) => void): boolean
    on(event: 'error', listener: () => void): unknown
  } | null
  readonly stdout: NodeJS.ReadableStream | null
  on(event: 'exit' | 'close', listener: (code: number | null, signal: string | null) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  kill(signal?: NodeJS.Signals): boolean
}

type SpawnFn = (command: string, args: readonly string[], options: SpawnOptions) => JsonLineChild

export interface JsonLineHelperHostOptions {
  /** The helper to run, or null when there is none on this machine. Read at each spawn. */
  spec(): JsonLineHelperSpec | null
  spawn?: SpawnFn
  maxReplyChars?: number
}

const defaultSpawn: SpawnFn = (command, args, options) => spawn(command, [...args], options)

interface Pending {
  resolve(result: JsonLineSendResult): void
  timer: ReturnType<typeof setTimeout>
}

export function createJsonLineHelperHost(options: JsonLineHelperHostOptions): JsonLineHelperHost {
  const run = options.spawn ?? defaultSpawn
  const maxReply = options.maxReplyChars ?? MAX_JSON_LINE_REPLY_CHARS
  let child: JsonLineChild | null = null
  let generation = 0
  let pending: Pending | null = null
  let buffer = ''

  const settle = (result: JsonLineSendResult): void => {
    const current = pending
    if (!current) return
    pending = null
    clearTimeout(current.timer)
    current.resolve(result)
  }

  const end = (target: JsonLineChild, signal: NodeJS.Signals): void => {
    if (child === target) {
      child = null
      buffer = ''
    }
    try {
      target.kill(signal)
    } catch {
      // Already gone.
    }
  }

  const start = (): JsonLineChild | null => {
    const spec = options.spec()
    if (!spec) return null
    let created: JsonLineChild
    try {
      created = run(spec.command, spec.args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    } catch {
      return null
    }
    child = created
    generation += 1
    buffer = ''
    const take = (chunk: string): void => {
      if (child !== created) return
      buffer += chunk
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '')
        buffer = buffer.slice(newline + 1)
        if (line.length > maxReply) {
          settle({ kind: 'exited' })
          end(created, 'SIGKILL')
          return
        } else {
          // A line nobody asked for is not part of the protocol: only a request in flight can receive one.
          settle({ kind: 'reply', line })
        }
        newline = buffer.indexOf('\n')
      }
      if (buffer.length > maxReply) {
        settle({ kind: 'exited' })
        end(created, 'SIGKILL')
      }
    }
    const stdout = created.stdout
    if (stdout) {
      if ('setEncoding' in stdout && typeof stdout.setEncoding === 'function') stdout.setEncoding('utf8')
      stdout.on('data', (chunk: string | Buffer) => take(typeof chunk === 'string' ? chunk : chunk.toString('utf8')))
    }
    const gone = (): void => {
      if (child === created) {
        child = null
        buffer = ''
      }
      settle({ kind: 'exited' })
    }
    created.on('error', gone)
    created.on('exit', gone)
    created.on('close', gone)
    created.stdin?.on('error', () => undefined)
    return created
  }

  return {
    get generation() {
      return generation
    },
    send(line, timeoutMs) {
      if (pending) return Promise.resolve({ kind: 'unavailable' })
      const target = child ?? start()
      if (!target || !target.stdin) return Promise.resolve({ kind: 'unavailable' })
      return new Promise<JsonLineSendResult>((resolve) => {
        const timer = setTimeout(() => {
          settle({ kind: 'timeout' })
          end(target, 'SIGKILL')
        }, timeoutMs)
        pending = { resolve, timer }
        try {
          target.stdin?.write(`${line}\n`, (error) => {
            if (error) {
              settle({ kind: 'exited' })
              end(target, 'SIGKILL')
            }
          })
        } catch {
          settle({ kind: 'exited' })
          end(target, 'SIGKILL')
        }
      })
    },
    stop() {
      const target = child
      settle({ kind: 'exited' })
      if (target) end(target, 'SIGKILL')
    }
  }
}
