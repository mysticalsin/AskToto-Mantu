/**
 * stdio MCP transport. Deliberately not the SDK StdioClientTransport: main owns the spawn (injected,
 * always shell:false + windowsHide + argument array), the environment (passed in, already scrubbed by the
 * caller), the stdout line cap, stderr handling and the process-tree kill.
 *
 * stderr is counted and discarded: it is untrusted server output and is never logged or surfaced.
 */
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { ResponseTooLargeError } from '../../mcp/mcpClient'

export const STDIO_MAX_LINE_BYTES = 1024 * 1024
export const STDIO_CLOSE_GRACE_MS = 2000

export interface StdioSpawnOptions {
  readonly shell: false
  readonly windowsHide: true
  readonly env: Readonly<Record<string, string>>
  readonly stdio: ['pipe', 'pipe', 'pipe']
  /** True only for a vetted `.cmd`/`.bat` shim whose command line cmdShimSpawn already quoted. */
  readonly windowsVerbatimArguments: boolean
  /** The verified folder of the pinned file; absent only in tests that inject their own spawn. */
  readonly cwd?: string
}

/** The slice of a ChildProcess the transport uses (so tests can inject a fake). */
export interface StdioChild {
  readonly stdin: {
    write(chunk: string, cb?: (err?: Error | null) => void): boolean
    end(): void
    on(event: 'error', l: (e: Error) => void): unknown
    once(event: 'drain', l: () => void): unknown
  } | null
  readonly stdout: { on(event: 'data', l: (chunk: Buffer) => void): unknown } | null
  readonly stderr: { on(event: 'data', l: (chunk: Buffer) => void): unknown } | null
  readonly pid?: number
  exitCode: number | null
  on(event: 'exit' | 'close', l: (...a: unknown[]) => void): unknown
  on(event: 'error', l: (e: Error) => void): unknown
}

export type StdioSpawn = (command: string, args: readonly string[], options: StdioSpawnOptions) => StdioChild

export interface StdioTransportOptions {
  readonly command: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly spawn: StdioSpawn
  /** Kills the child and its descendants (taskkill /T /F on Windows). */
  readonly killTree: (child: StdioChild) => void
  readonly maxLineBytes?: number
  readonly graceMs?: number
  /** From cmdShimSpawn only (see StdioSpawnOptions). */
  readonly windowsVerbatimArguments?: boolean
  /** Working directory of the child: the ACL/permission-verified folder of the pinned file. */
  readonly cwd?: string
}

export class StdioTransport implements Transport {
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void
  sessionId?: string

  stderrBytes = 0

  private child: StdioChild | null = null
  private exited = false
  private closedEmitted = false
  private closing: Promise<void> | null = null
  private pending = 0
  private waiters: Array<() => void> = []
  private readonly maxLine: number
  private readonly graceMs: number
  private readonly readBuffer = new ReadBuffer()

  constructor(private readonly opts: StdioTransportOptions) {
    this.maxLine = opts.maxLineBytes ?? STDIO_MAX_LINE_BYTES
    this.graceMs = opts.graceMs ?? STDIO_CLOSE_GRACE_MS
  }

  async start(): Promise<void> {
    if (this.child) throw new Error('StdioTransport already started')
    const child = this.opts.spawn(this.opts.command, [...this.opts.args], {
      shell: false,
      windowsHide: true,
      env: this.opts.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsVerbatimArguments: this.opts.windowsVerbatimArguments === true,
      ...(this.opts.cwd === undefined ? {} : { cwd: this.opts.cwd })
    })
    this.child = child
    child.on('error', (e) => {
      this.onerror?.(e)
      this.markExited()
    })
    child.on('exit', () => this.markExited())
    child.on('close', () => this.markExited())
    child.stdin?.on('error', (e) => this.onerror?.(e))
    child.stderr?.on('data', (chunk) => {
      this.stderrBytes += chunk.length
    })
    child.stdout?.on('data', (chunk) => this.onStdout(chunk))
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const stdin = this.child?.stdin
    if (!this.child || !stdin || this.exited || this.closing) {
      throw new Error('StdioTransport is not connected')
    }
    const line = serializeMessage(message)
    await new Promise<void>((resolve, reject) => {
      const ok = stdin.write(line, (err) => (err ? reject(err) : undefined))
      if (ok) resolve()
      else stdin.once('drain', resolve)
    })
  }

  close(): Promise<void> {
    if (!this.closing) this.closing = this.doClose()
    return this.closing
  }

  private async doClose(): Promise<void> {
    const child = this.child
    this.readBuffer.clear()
    if (child) {
      if (!this.exited) {
        try {
          child.stdin?.end()
        } catch {
          /* stdin already closed */
        }
        await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), this.graceMs)
          this.waiters.push(() => {
            clearTimeout(timer)
            resolve(true)
          })
        })
      }
      // Always signal the group/tree, even after a clean exit: a child can leave descendants behind (F5).
      try {
        this.opts.killTree(child)
      } catch {
        /* best effort */
      }
    }
    this.emitClosed()
  }

  private markExited(): void {
    this.exited = true
    const w = this.waiters
    this.waiters = []
    for (const f of w) f()
    // Unrequested exit: surface close so pending requests reject.
    if (!this.closing) this.emitClosed()
  }

  private emitClosed(): void {
    if (this.closedEmitted) return
    this.closedEmitted = true
    this.onclose?.()
  }

  private onStdout(chunk: Buffer): void {
    if (this.closing) return
    // Line cap: bytes since the last newline may never exceed maxLine (checked before buffering).
    let start = 0
    for (;;) {
      const nl = chunk.indexOf(0x0a, start)
      const end = nl === -1 ? chunk.length : nl
      this.pending += end - start
      if (this.pending > this.maxLine) {
        this.readBuffer.clear()
        this.onerror?.(new ResponseTooLargeError(this.maxLine))
        void this.close()
        return
      }
      if (nl === -1) break
      this.pending = 0
      start = nl + 1
    }
    this.readBuffer.append(chunk)
    for (;;) {
      let message: JSONRPCMessage | null
      try {
        message = this.readBuffer.readMessage()
      } catch {
        // The parse error text may quote untrusted server output; report a fixed sentence only.
        this.onerror?.(new Error('Invalid MCP stdio message'))
        continue
      }
      if (message === null) break
      this.onmessage?.(message)
    }
  }
}
