/**
 * Warm claude-cli: keeps one `claude` child started (streaming-JSON input) so an ask does not pay the CLI's start.
 *
 * Rules (each pinned in cli-warm.test.ts):
 *  - One child, for one model, and an ask never replaces it with a step-up model. An ask for another model, an Opus model, or one that arrives while the child is
 *    busy runs the ordinary one-shot spawn (cli.ts), unchanged.
 *  - No ask ends another: a child with an ask on it is never replaced or retired for a model. A stop (sign-out,
 *    owner change, quit) settles every ask held here with its reason.
 *  - A weak PC runs at most one cold child beside the warm one, Codex included; further asks wait (cli-warm-cold.ts).
 *  - A usage-limit pause lets running answers finish: only the unused child is ended.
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
import { PROVIDERS, type ProviderId } from '@shared/providers'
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
import { ColdAsks, type QueuedAsk } from './cli-warm-cold'
import { classifyExhaustion } from './llm/exhaustion'
import { redactUrlCredentials } from './net/proxy-url'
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
const GATE_CLOSED = 'Claude Code is not available right now (disconnected, signed out or paused)'
const OWNER_CHANGED = 'the signed-in account changed'

export interface WarmGate {
  /** The CLI is connected, the user is signed in (or pass-through), and the provider is not parked. */
  eligible(): boolean
  /** Not eligible only because the provider is parked (usage limit): what already runs may finish. */
  paused?(): boolean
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
  /** Caps the CLI children on a low-end machine. Default false. */
  weakPc?: boolean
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
  private launching = false
  /** How to end each ask that is waiting for, or running on, the warm child. */
  private readonly live = new Set<(message: string) => void>()
  private readonly cold: ColdAsks
  private readonly timer: DelayScheduler
  private readonly now: () => number

  constructor(private readonly deps: WarmCliDeps) {
    this.timer = deps.timer ?? scheduleTimeout
    this.now = deps.now ?? Date.now
    this.cold = new ColdAsks(
      deps.oneShot ?? runCliStream,
      // The warm child, or one on its way, takes one of the two places.
      () => (!deps.weakPc ? Infinity : this.session || this.launching ? 1 : 2),
      (opts) => this.tryIdle(opts),
      this.timer
    )
  }

  /** Start (or keep) the child for `model`; ends it when warming is not allowed now. Fire and forget. */
  prewarm(model: string): void {
    this.ensure(model || PROVIDERS['claude-cli'].fastModel)
  }

  /** Ends a child nobody is waiting on, so the next one starts with the current settings. Cold asks run on. */
  stopIfIdle(): void {
    if (this.live.size === 0) this.dropChild()
  }

  /** Sign-out, quit and the like: settle every ask held here, then end the child. */
  stop(why = 'Claude Code was stopped', only?: ProviderId): void {
    const message = `${PROVIDERS[only ?? 'claude-cli'].label}: this answer was stopped because ${why}.`
    const asks = [...this.live]
    this.live.clear()
    this.dropChild()
    this.cold.stop(message, only)
    for (const end of asks) end(message)
  }

  /** End the child and any start in flight. Asks waiting for it fall back to a cold process. */
  private dropChild(): void {
    this.token++
    this.launching = false
    this.cancelIdle?.()
    this.cancelIdle = null
    const s = this.session
    this.session = null
    s?.kill()
    // A queued ask may take the place; after this turn, so a replacement being started counts first.
    this.cold.drainSoon()
  }

  /** True when a ready or starting child exists (tests and diagnostics). */
  hasSession(): boolean {
    return this.session !== null && this.session.phase() !== 'dead'
  }

  /**
   * Run an ask on the warm child, or return null so the caller spawns the one-shot. When it returns a handle the
   * ask is theirs to settle exactly once through `opts.handlers`.
   */
  tryAsk(opts: QueuedAsk): { abort: () => void } | null {
    // Codex has no warm child, but on a weak PC it takes a place like any cold one.
    if (opts.providerId === 'codex-cli') return this.aside(opts)
    if (opts.providerId !== 'claude-cli') return null
    const model = opts.model || PROVIDERS['claude-cli'].fastModel
    if (!this.eligible()) {
      this.closeGate()
      return this.aside(opts)
    }
    this.endOtherOwner()
    if (!this.warmable(model)) {
      this.retire()
      return this.aside(opts)
    }
    const s = this.session
    // A step-up question runs one-shot beside the warm base child, which stays for the next ordinary one.
    if (model !== PROVIDERS['claude-cli'].fastModel && s?.model !== model) return this.aside(opts)
    if (!s || s.model !== model || s.phase() === 'dead') {
      this.ensure(model)
      return this.aside(opts)
    }
    if (s.phase() === 'busy') return this.aside(opts)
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

  private warmable(model: string): boolean {
    return process.env.METIS_WARM_CLI !== '0' && !/opus/i.test(model) && this.now() >= this.pausedUntil
  }

  private eligible(): boolean {
    try {
      return this.deps.gate.eligible()
    } catch {
      return false
    }
  }

  /** Once, for the child that was warm. With none, the asks held here were started under the closed gate. */
  private closeGate(): void {
    if (!this.session && !this.launching) return
    let paused = false
    try {
      paused = this.deps.gate.paused?.() === true
    } catch {
      /* unreadable: stop */
    }
    if (!paused) return this.stop(GATE_CLOSED, 'claude-cli')
    this.endOtherOwner()
    this.retire()
  }

  /** A child started for someone else must not serve, or keep answering, under the new owner. */
  private endOtherOwner(): void {
    if (this.session && this.sessionGen !== this.safeGeneration()) this.stop(OWNER_CHANGED)
  }

  private occupied(): boolean {
    return this.live.size > 0 && this.session !== null && this.session.phase() !== 'dead'
  }

  /** End an unused child; one with an ask on it stays. */
  private retire(): void {
    if (!this.occupied()) this.dropChild()
  }

  /** The caller's own one-shot (null), except on a weak PC, where it has to wait for a free place. */
  private aside(opts: QueuedAsk): { abort: () => void } | null {
    return this.deps.weakPc && process.env.METIS_WARM_CLI !== '0' ? this.cold.run(opts) : null
  }

  /** The warm child, only if it is free for this ask right now. */
  private tryIdle(opts: RunCliStreamOpts): { abort: () => void } | null {
    const s = this.session
    const model = opts.model || PROVIDERS['claude-cli'].fastModel
    if (opts.providerId !== 'claude-cli') return null
    const free = s && s.model === model && this.live.size === 0 && /^(ready|resetting)$/.test(s.phase())
    return free ? this.runAsk(s, model, opts) : null
  }

  private ensure(model: string): void {
    if (!this.eligible()) return this.closeGate()
    this.endOtherOwner()
    if (!this.warmable(model)) return this.retire()
    const s = this.session
    if (s && s.model === model && s.phase() !== 'dead') return this.armIdle()
    if (this.occupied() || (this.deps.weakPc && this.cold.count > 1)) return
    this.dropChild()
    void this.begin(model, this.safeGeneration())
  }

  private async begin(model: string, gen: string): Promise<void> {
    const token = ++this.token
    this.launching = true
    const target = await (this.deps.launch ?? defaultLaunch)(model).catch(() => null)
    if (token !== this.token) return
    this.launching = false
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
    } else if (respawn && model) this.ensure(model)
    // With no replacement started, the place the dead child held is free.
    this.cold.drain()
  }

  private armIdle(): void {
    this.cancelIdle?.()
    this.cancelIdle = this.timer(() => {
      if (this.session?.phase() === 'busy') return this.armIdle()
      this.dropChild()
    }, WARM_IDLE_MS)
  }

  private runAsk(s: WarmSession, model: string, opts: RunCliStreamOpts): { abort: () => void } {
    const cfg = CLI_CONFIGS['claude-cli']
    const label = PROVIDERS['claude-cli'].label
    let running = true
    let aborted = false
    let emitted = false
    let lease: WarmLease | null = null
    let handedOver: { abort: () => void } | null = null
    let wd: { ping: () => void; clear: () => void } | null = null
    const idleMs = opts.idleMs ?? STREAM_IDLE_MS

    const end = (message: string): void => {
      lease = null
      settle(() => opts.handlers.onError(message))
    }
    const leave = (): void => {
      running = false
      wd?.clear()
      this.live.delete(end)
    }
    const settle = (emit: () => void): void => {
      if (!running) return
      leave()
      emit()
    }
    this.live.add(end)
    const handOver = (): void => {
      if (aborted || !running) return
      leave()
      lease = null
      handedOver = this.cold.run(opts)
    }
    const release = (): void => {
      lease?.finish()
      lease = null
      this.asks++
      if (!this.eligible()) this.closeGate()
      else if (this.asks >= WARM_MAX_ASKS) {
        this.dropChild()
        this.ensure(model)
      } else this.armIdle()
      this.cold.drain()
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
        if (this.deps.stopOnLimit !== false && classifyExhaustion(cliError)) this.dropChild()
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
      const tail = redactUrlCredentials(stderr.trim())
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
        this.cold.drain()
      }, idleMs)
      const stdinContent = [opts.system, opts.prompt].filter(Boolean).join('\n\n')
      if (!lease.send(stdinContent)) {
        // A failed write has already ended the child and handed the ask over.
        lease?.abandon()
        handOver()
      }
    })()
    return {
      abort: () => {
        aborted = true
        leave()
        handedOver?.abort()
        if (lease) {
          lease.abandon()
          lease = null
          this.ensure(model)
        }
        this.cold.drainSoon()
      }
    }
  }
}
