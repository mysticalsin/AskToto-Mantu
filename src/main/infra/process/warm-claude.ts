/**
 * One long-lived `claude` child in streaming-JSON input mode, kept started so an ask does not pay the CLI's start.
 *
 * Isolation is by construction: a session serves one ask at a time and, when the ask ends, the conversation is
 * reset with the CLI's own local `/clear` before the next ask may use it. The reset is proved, not assumed: it must
 * report a conversation reset with a NEW session id, and the next ask's `init` line must carry exactly that id.
 * Anything else (a repeated id, a missing acknowledgement, a late answer) kills the child, so one ask's context can
 * never reach another's. `/clear` also finishes the CLI's own lazy start, so a freshly started session is primed.
 *
 * This file owns the process only; what a line means for an ask lives in cli-warm.ts.
 */
import { execFile, spawn, type ChildProcess, type ExecFileException, type ExecFileOptions } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { childEnv, validatedWindowsSystemRoot } from '../../child-env'
import { scheduleTimeout, type DelayScheduler } from '../scheduler/timers'

export interface WarmTarget {
  command: string
  args: readonly string[]
  env: NodeJS.ProcessEnv
  windowsVerbatimArguments?: boolean
}

export type WarmPhase = 'starting' | 'ready' | 'busy' | 'resetting' | 'dead'

/** Why a leased ask lost its session before its answer ended. */
export type WarmLoss = 'exited' | 'spawn-error' | 'write-failed' | 'session-mismatch' | 'reset-failed'

export interface WarmLease {
  /** Write the ask as one user message. False when the child can no longer take it. */
  send(text: string): boolean
  /** The ask is over (answered, failed or timed out upstream): reset the conversation, then free the session. */
  finish(): void
  /** The ask was cancelled mid-turn: a running turn cannot be taken back, so the child is ended. */
  abandon(): void
}

export interface WarmLeaseSink {
  onLine(line: string): void
  onLost(reason: WarmLoss, stderrTail: string): void
}

/** How long a finished turn may take to print its closing `result` line before the child is ended. */
const RESULT_GRACE_MS = 5_000
/** How long a `/clear` may take to acknowledge before the child is ended. */
const RESET_GRACE_MS = 5_000

const CLEAR_MESSAGE = JSON.stringify({ type: 'user', message: { role: 'user', content: '/clear' } })

function isPending(value: void | Promise<void>): value is Promise<void> {
  return typeof (value as Promise<void> | undefined)?.then === 'function'
}

/** How long Windows may take to walk a shim tree before the direct signal runs. */
const TASKKILL_TIMEOUT_MS = 10_000

export type WarmTaskkill = (
  file: string,
  args: readonly string[],
  options: ExecFileOptions,
  callback: (error: ExecFileException | null) => void
) => void

function defaultTaskkill(
  file: string,
  args: readonly string[],
  options: ExecFileOptions,
  callback: (error: ExecFileException | null) => void
): void {
  execFile(file, [...args], options, (error) => callback(error))
}

/**
 * Tree-kill a warm Windows `.cmd` shim and report the result. `killWindowsProcessTree` swallows
 * taskkill's error and returns before the walk finishes, so a following `child.kill()` would
 * drop cmd.exe and orphan the grandchild. This waits for the same pinned `taskkill /T /F`.
 * Off Windows it does nothing; the session signals the child itself.
 */
export function killWarmProcessTree(
  pid: number | undefined,
  exec: WarmTaskkill = defaultTaskkill
): Promise<void> | void {
  if (process.platform !== 'win32' || typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return
  const taskkill = `${validatedWindowsSystemRoot()}\\System32\\taskkill.exe`
  return new Promise((resolve, reject) => {
    exec(
      taskkill,
      ['/pid', String(pid), '/T', '/F'],
      { windowsHide: true, timeout: TASKKILL_TIMEOUT_MS, env: childEnv() },
      (error) => {
        if (error) reject(error)
        else resolve()
      }
    )
  })
}

export interface WarmSessionOptions {
  model: string
  target: WarmTarget
  /**
   * Kills a process tree. A promise is an in-flight Windows taskkill: the child is signalled
   * only after it settles, so cmd.exe is not dropped before `/T` walks the tree. A void return
   * (or a throw) signals the child immediately.
   */
  killTree?: (pid: number | undefined) => void | Promise<void>
  timer?: DelayScheduler
}

export class WarmSession {
  readonly model: string
  private child: ChildProcess | null = null
  private cwd: string | undefined
  private state: WarmPhase = 'starting'
  private sessionId: string | undefined
  private sink: WarmLeaseSink | null = null
  private turnOpen = false
  private finished = false
  private stderr = ''
  private readonly readyWaiters: Array<(ok: boolean) => void> = []
  private readonly deadListeners: Array<(clean: boolean) => void> = []
  private cancelGrace: (() => void) | null = null
  private ended = false
  private everReady = false
  private readonly timer: DelayScheduler

  constructor(private readonly opts: WarmSessionOptions) {
    this.model = opts.model
    this.timer = opts.timer ?? scheduleTimeout
    void this.start()
  }

  phase(): WarmPhase {
    return this.state
  }

  /** True once the child has finished its first priming reset (a start that never got there is a failed start). */
  hasBeenReady(): boolean {
    return this.everReady
  }

  /** Resolves true when the session is ready, false when it died or `ms` passed first. Never rejects. */
  whenReady(ms: number): Promise<boolean> {
    if (this.state === 'ready') return Promise.resolve(true)
    if (this.state === 'dead') return Promise.resolve(false)
    return new Promise((resolve) => {
      let settled = false
      const cancel = this.timer(() => settle(false), ms)
      const settle = (ok: boolean): void => {
        if (settled) return
        settled = true
        cancel()
        resolve(ok)
      }
      this.readyWaiters.push(settle)
    })
  }

  /** `clean` is true when this side ended the child on purpose (kill, abandon), false for a crash or violation. */
  onDead(listener: (clean: boolean) => void): void {
    this.deadListeners.push(listener)
  }

  /** Take the session for one ask; null unless it is ready. */
  lease(sink: WarmLeaseSink): WarmLease | null {
    if (this.state !== 'ready' || !this.child) return null
    this.state = 'busy'
    this.sink = sink
    this.turnOpen = false
    this.finished = false
    let over = false
    return {
      send: (text) => {
        if (over || this.state !== 'busy') return false
        this.turnOpen = true
        return this.write(JSON.stringify({ type: 'user', message: { role: 'user', content: text } }))
      },
      finish: () => {
        if (over) return
        over = true
        this.endTurn()
      },
      abandon: () => {
        if (over) return
        over = true
        this.sink = null
        this.kill()
      }
    }
  }

  /** End the child. Idempotent; the temporary working directory goes with it. */
  kill(): void {
    this.die(true, null)
  }

  // ─── internals ─────────────────────────────────────────────────────────────────

  private async start(): Promise<void> {
    try {
      this.cwd = await mkdtemp(join(tmpdir(), 'asktoto-cli-'))
    } catch {
      return this.die(false, 'spawn-error')
    }
    if (this.ended) return this.removeCwd()
    let child: ChildProcess
    try {
      child = spawn(this.opts.target.command, [...this.opts.target.args], {
        cwd: this.cwd,
        env: this.opts.target.env,
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: this.opts.target.windowsVerbatimArguments,
        stdio: ['pipe', 'pipe', 'pipe']
      })
    } catch {
      return this.die(false, 'spawn-error')
    }
    this.child = child
    child.stdin?.on('error', () => {})
    child.stderr?.on('data', (c: Buffer) => {
      this.stderr = (this.stderr + c.toString('utf8')).slice(-500)
    })
    child.on('error', () => this.die(false, 'spawn-error'))
    child.on('close', () => this.die(false, 'exited'))
    if (child.stdout) {
      createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => this.onLine(line))
    }
    // The priming reset: the CLI finishes its own lazy start here, off the user's clock.
    this.armGrace(RESET_GRACE_MS, 'reset-failed')
    this.write(CLEAR_MESSAGE)
  }

  private write(line: string): boolean {
    const stdin = this.child?.stdin
    // A destroyed or ended stdin throws EPIPE on Windows. Fail the write; never report it as sent.
    if (!stdin || stdin.destroyed || stdin.writableEnded) {
      this.die(false, 'write-failed')
      return false
    }
    try {
      stdin.write(`${line}\n`, 'utf8')
      return true
    } catch {
      this.die(false, 'write-failed')
      return false
    }
  }

  private onLine(line: string): void {
    if (this.ended || !line.trim()) return
    let obj: { type?: unknown; subtype?: unknown; session_id?: unknown; local_command?: unknown } | null = null
    try {
      const parsed: unknown = JSON.parse(line)
      obj = typeof parsed === 'object' && parsed !== null ? parsed : null
    } catch {
      obj = null
    }
    if (obj?.type === 'result' && obj.local_command === 'clear') return this.onClearAck(obj.session_id)
    if (this.state === 'busy' && this.sink) {
      if (obj?.type === 'system' && obj.subtype === 'init' && obj.session_id !== this.sessionId) {
        // The turn is running in a conversation other than the freshly reset one: nothing of it may be served.
        return this.die(false, 'session-mismatch')
      }
      this.sink.onLine(line)
    }
    if (obj?.type === 'result' && this.turnOpen) {
      this.turnOpen = false
      if (this.finished) this.startReset()
    }
  }

  private onClearAck(id: unknown): void {
    if (typeof id !== 'string' || !id || id === this.sessionId) return this.die(false, 'reset-failed')
    this.sessionId = id
    this.disarmGrace()
    this.state = 'ready'
    this.everReady = true
    for (const w of this.readyWaiters.splice(0)) w(true)
  }

  private endTurn(): void {
    this.sink = null
    this.finished = true
    this.state = 'resetting'
    if (!this.turnOpen) return this.startReset()
    this.armGrace(RESULT_GRACE_MS, 'reset-failed')
  }

  private startReset(): void {
    if (this.ended) return
    this.state = 'resetting'
    this.armGrace(RESET_GRACE_MS, 'reset-failed')
    this.write(CLEAR_MESSAGE)
  }

  private armGrace(ms: number, reason: WarmLoss): void {
    this.disarmGrace()
    this.cancelGrace = this.timer(() => this.die(false, reason), ms)
  }

  private disarmGrace(): void {
    this.cancelGrace?.()
    this.cancelGrace = null
  }

  private die(clean: boolean, reason: WarmLoss | null): void {
    if (this.ended) return
    this.ended = true
    this.state = 'dead'
    this.disarmGrace()
    const child = this.child
    this.child = null
    if (child) this.endChild(child)
    this.removeCwd()
    const sink = this.sink
    this.sink = null
    if (sink && reason) sink.onLost(reason, this.stderr)
    for (const w of this.readyWaiters.splice(0)) w(false)
    for (const l of this.deadListeners.splice(0)) l(clean)
  }

  /**
   * Close stdin and reap a live child. `killTree` runs first. When it returns a promise, the
   * direct signal waits until taskkill has finished: killing cmd.exe earlier orphans the
   * grandchild. The signal still runs after a successful taskkill (the shim is already gone)
   * and after a failed one (taskkill's error is otherwise swallowed). A pid that already
   * exited is not tree-killed: taskkill on it can hit a recycled Windows pid.
   */
  private endChild(child: ChildProcess): void {
    try {
      child.stdin?.end()
    } catch {
      /* already closed */
    }
    if (child.exitCode !== null || child.signalCode !== null) return
    const pid = child.pid
    const killTree = this.opts.killTree
    const tree = typeof pid === 'number' && pid > 0 && typeof killTree === 'function'
    if (!tree) {
      this.killChild(child)
      return
    }
    let pending: void | Promise<void>
    try {
      pending = killTree(pid)
    } catch {
      this.killChild(child)
      return
    }
    if (isPending(pending)) {
      void pending.then(
        () => this.killChild(child),
        () => this.killChild(child)
      )
      return
    }
    this.killChild(child)
  }

  private killChild(child: ChildProcess): void {
    try {
      child.kill()
    } catch {
      /* already gone */
    }
  }

  private removeCwd(): void {
    const dir = this.cwd
    this.cwd = undefined
    if (!dir) return
    // EBUSY/EPERM while the shim holds the directory: retry, then swallow.
    const rmOpts = { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }
    try {
      void rm(dir, rmOpts).catch(() => undefined)
    } catch {
      /* best-effort */
    }
  }
}
