/**
 * Warm claude-cli: keeps one `claude` child started (streaming-JSON input) so an ask does not pay the CLI's start.
 *
 * Rules (each pinned in cli-warm.test.ts):
 *  - One child, for one model, and an ask never replaces it with a step-up model. An ask for another model, an Opus model, or one that arrives while the child is
 *    busy runs the ordinary one-shot spawn (cli.ts), unchanged.
 *  - No conversation carries over: the child resets with `/clear` after every ask and must prove the reset
 *    before it takes another (see infra/process/warm-claude.ts).
 *  - Any trouble before the first answer text (child gone, not ready in time, reset not proved) falls back to the
 *    one-shot spawn for that same ask. After text was shown, the ask fails like a one-shot would.
 *  - Never warm while the CLI is disconnected, signed out, parked on a usage limit, or after the owner changed:
 *    the gate is asked on every ask and every warm-up, and a changed generation replaces the child.
 *  - A cancelled ask ends the child (a running turn cannot be taken back) and a replacement starts at once.
 *  - 10 minutes without an ask ends the child; so does quitting. Three crashes in a row stop warming for 10 minutes.
 *  - Windows uses the same gate. Stopping, aborting, or timing out kills the `.cmd` shim's process tree.
 */
import { PROVIDERS } from '@shared/providers'
import {
  CLI_CONFIGS,
  cliEnv,
  idleWatchdog,
  resolveBin,
  resolveSpawnTarget,
  runCliStream,
  STREAM_IDLE_MS,
  type RunCliStreamOpts
} from './cli'
import { isProtocolLine } from './cli-lean'
import { classifyExhaustion } from './llm/exhaustion'
import { killWarmProcessTree, WarmSession, type WarmLease, type WarmTarget } from './infra/process/warm-claude'
import { scheduleTimeout, type DelayScheduler } from './infra/scheduler/timers'

/** An idle child is ended after this long without an ask. */
export const WARM_IDLE_MS = 10 * 60_000
/** An ask waits at most this long for a child that is still starting or resetting before it spawns itself. */
export const WARM_READY_WAIT_MS = 600
/** A child that served this many asks is replaced, so a long-running one never accumulates. */
export const WARM_MAX_ASKS = 40
const CRASH_LIMIT = 3
const CRASH_PAUSE_MS = 10 * 60_000

export interface WarmGate {
  /** The CLI is connected, the user is signed in (or pass-through), and the provider is not parked. */
  eligible(): boolean
  /** Changes whenever the signed-in owner or the memory partition changes. */
  generation(): string
}

export interface WarmCliDeps {
  gate: WarmGate
  launch?: (model: string) => Promise<WarmTarget | null>
  createSession?: (o: { model: string; target: WarmTarget }) => WarmSession
  oneShot?: (opts: RunCliStreamOpts) => { abort: () => void }
  timer?: DelayScheduler
  now?: () => number
  /** Test seam. Eligibility ignores it; Windows warms under the same rules as every other host. */
  platform?: NodeJS.Platform
  /** Default true. The benchmark driver sets false: its account is capped, and every reply would end the child. */
  stopOnLimit?: boolean
}

/** The child to keep warm: the ordinary claude-cli args plus streaming-JSON input, with the same scrubbed env. */
export function warmTarget(bin: string, model: string): WarmTarget | null {
  const cfg = CLI_CONFIGS['claude-cli']
  if (!cfg) return null
  try {
    const t = resolveSpawnTarget(bin, [...cfg.buildArgs({ model }), '--input-format', 'stream-json'])
    return {
      command: t.command,
      args: t.args,
      env: { ...cliEnv('claude-cli'), ...t.env },
      windowsVerbatimArguments: t.windowsVerbatimArguments
    }
  } catch {
    return null
  }
}

async function defaultLaunch(model: string): Promise<WarmTarget | null> {
  const bin = await resolveBin('claude')
  return bin ? warmTarget(bin, model) : null
}

export class WarmCli {
  private session: WarmSession | null = null
  private sessionGen = ''
  private token = 0
  private asks = 0
  private crashes = 0
  private pausedUntil = 0
  private cancelIdle: (() => void) | null = null
  private readonly timer: DelayScheduler
  private readonly now: () => number

  constructor(private readonly deps: WarmCliDeps) {
    this.timer = deps.timer ?? scheduleTimeout
    this.now = deps.now ?? Date.now
  }

  /** Start (or keep) the child for `model`; ends it when warming is not allowed now. Fire and forget. */
  prewarm(model: string): void {
    this.ensure(model || PROVIDERS['claude-cli'].fastModel)
  }

  /** End the child and stop any start in flight. */
  stop(): void {
    this.token++
    this.cancelIdle?.()
    this.cancelIdle = null
    const s = this.session
    this.session = null
    s?.kill()
  }

  /** True when a ready or starting child exists (tests and diagnostics). */
  hasSession(): boolean {
    return this.session !== null && this.session.phase() !== 'dead'
  }

  /**
   * Run an ask on the warm child, or return null so the caller spawns the one-shot. When it returns a handle the
   * ask is theirs to settle exactly once through `opts.handlers`.
   */
  tryAsk(opts: RunCliStreamOpts): { abort: () => void } | null {
    if (opts.providerId !== 'claude-cli') return null
    const model = opts.model || PROVIDERS['claude-cli'].fastModel
    if (!this.allowed(model)) {
      this.stop()
      return null
    }
    const s = this.session
    // A step-up question runs one-shot beside the warm base child, which stays for the next ordinary one.
    if (model !== PROVIDERS['claude-cli'].fastModel && s?.model !== model) return null
    if (!s || s.model !== model || this.sessionGen !== this.safeGeneration() || s.phase() === 'dead') {
      this.ensure(model)
      return null
    }
    if (s.phase() === 'busy') return null
    return this.runAsk(s, model, opts)
  }

  // ─── internals ─────────────────────────────────────────────────────────────────

  private safeGeneration(): string {
    try {
      return this.deps.gate.generation()
    } catch {
      return ''
    }
  }

  private allowed(model: string): boolean {
    if (process.env.METIS_WARM_CLI === '0') return false
    if (/opus/i.test(model)) return false
    if (this.now() < this.pausedUntil) return false
    try {
      return this.deps.gate.eligible()
    } catch {
      return false
    }
  }

  private ensure(model: string): void {
    if (!this.allowed(model)) return this.stop()
    const gen = this.safeGeneration()
    const s = this.session
    if (s && s.model === model && this.sessionGen === gen && s.phase() !== 'dead') return this.armIdle()
    this.stop()
    void this.begin(model, gen)
  }

  private async begin(model: string, gen: string): Promise<void> {
    const token = ++this.token
    const target = await (this.deps.launch ?? defaultLaunch)(model).catch(() => null)
    if (token !== this.token) return
    if (!target) return this.noteCrash(false)
    const create = this.deps.createSession ?? ((o) => new WarmSession({ ...o, killTree: killWarmProcessTree }))
    const s = create({ model, target })
    this.session = s
    this.sessionGen = gen
    this.asks = 0
    s.onDead((clean) => {
      if (this.session !== s) return
      this.session = null
      this.cancelIdle?.()
      this.cancelIdle = null
      if (!clean) this.noteCrash(true, model)
    })
    this.armIdle()
  }

  private noteCrash(respawn: boolean, model?: string): void {
    this.crashes++
    if (this.crashes >= CRASH_LIMIT) {
      this.crashes = 0
      this.pausedUntil = this.now() + CRASH_PAUSE_MS
      return
    }
    if (respawn && model) this.ensure(model)
  }

  private armIdle(): void {
    this.cancelIdle?.()
    this.cancelIdle = this.timer(() => {
      if (this.session?.phase() === 'busy') return this.armIdle()
      this.stop()
    }, WARM_IDLE_MS)
  }

  private runAsk(s: WarmSession, model: string, opts: RunCliStreamOpts): { abort: () => void } {
    const cfg = CLI_CONFIGS['claude-cli']
    const label = PROVIDERS['claude-cli'].label
    const oneShot = this.deps.oneShot ?? runCliStream
    let running = true
    let aborted = false
    let emitted = false
    let lease: WarmLease | null = null
    let handedOver: { abort: () => void } | null = null
    let wd: { ping: () => void; clear: () => void } | null = null
    const idleMs = opts.idleMs ?? STREAM_IDLE_MS

    const settle = (emit: () => void): void => {
      if (!running) return
      running = false
      wd?.clear()
      emit()
    }
    const handOver = (): void => {
      if (aborted || !running) return
      running = false
      wd?.clear()
      lease = null
      handedOver = oneShot(opts)
    }
    const release = (): void => {
      lease?.finish()
      lease = null
      this.asks++
      if (this.asks >= WARM_MAX_ASKS) {
        this.stop()
        this.ensure(model)
      } else this.armIdle()
    }

    const onLine = (line: string): void => {
      if (!running) return
      if (isProtocolLine(line)) wd?.ping()
      try {
        const text = cfg?.parseLine(line) ?? null
        if (text !== null) {
          emitted = true
          opts.handlers.onDelta(text)
        }
      } catch {
        /* non-JSON chatter is ignored */
      }
      const cliError = cfg?.errorResultLine?.(line)
      if (cliError) {
        settle(() => opts.handlers.onError(`${label}: ${cliError}`))
        release()
        // A usage limit parks the provider upstream: nothing is left to keep warm.
        if (this.deps.stopOnLimit !== false && classifyExhaustion(cliError)) this.stop()
      } else if (cfg?.isResultLine?.(line)) {
        settle(() => opts.handlers.onDone({ cacheStatus: 'n/a' }))
        this.crashes = 0
        release()
      }
    }

    const onLost = (_reason: string, stderr: string): void => {
      lease = null
      if (!running) return
      // Nothing shown yet: the same ask runs as the one-shot spawn, so a broken warm child costs time, not the answer.
      if (!emitted) return handOver()
      const tail = stderr.trim()
      settle(() => opts.handlers.onError(`${label}: ${tail || 'the CLI ended before finishing its answer'}`))
    }

    void (async () => {
      const ready = await s.whenReady(WARM_READY_WAIT_MS)
      if (!running || aborted) return
      lease = ready ? s.lease({ onLine, onLost }) : null
      if (!lease) return handOver()
      wd = idleWatchdog(() => {
        settle(() => opts.handlers.onError(`${label}: stream timed out, no output for ${Math.round(idleMs / 1000)}s.`))
        lease?.abandon()
        lease = null
        this.ensure(model)
      }, idleMs)
      const stdinContent = [opts.system, opts.prompt].filter(Boolean).join('\n\n')
      if (!lease.send(stdinContent)) {
        lease.abandon()
        handOver()
      }
    })()
    return {
      abort: () => {
        aborted = true
        running = false
        wd?.clear()
        handedOver?.abort()
        if (lease) {
          lease.abandon()
          lease = null
          this.ensure(model)
        }
      }
    }
  }
}
