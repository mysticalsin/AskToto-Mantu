import { totalmem } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import type { AppleEngineStatus, AskMode } from '@shared/ipc'
import { mainLog } from '../logger'
import { modelPaths as resolveLocalModelPaths, verifyIntegrity } from './local-models'
import * as localRuntime from './local-runtime'
import * as fmRuntime from './fm-runtime'
import { streamOpenAI } from './openai'
import type { HkMRamFloorOverride } from '../qa-hk-m'
import { type StreamOptions, type StreamHandle, errMsg } from './shared'

// Local completions are task-shaped, not generic 4k-token chat turns. These bounds preserve the current
// spoken-suggestion (~15–40 seconds), tight-summary, and screen-help contracts. Character ceilings are
// defensive input limits, not token-fit guarantees; the engine enforces its actual context size. Cloud
// providers keep their established budgets because only this strategy sets StreamOptions.maxOutputTokens.
export const LOCAL_OUTPUT_TOKEN_BUDGETS = Object.freeze({ suggest: 96, summary: 512, vision: 384 })
const LOCAL_SYSTEM_CHAR_CAP = 40_000 // matches personas.ts contextBlock's existing imported-context cap
const LOCAL_SUMMARY_TRANSCRIPT_CHAR_CAP = 80_000

/** Conservative characters per token for sizing a request against a context window. English transcripts
 *  run about four; three leaves room for names, numbers and accented text. */
export const LOCAL_CHARS_PER_TOKEN = 3

/** Apple's on-device model context window (prompt plus answer). */
export const FM_CONTEXT_TOKENS = 4096

/** Tokens one llama-server slot holds for `modelId`: the running sidecar's when it is up, else what the
 *  next start would get on this machine. Every local request must fit one slot. */
export function localSlotTokens(modelId: string): number {
  const paths = resolveLocalModelPaths(modelId)
  const running = localRuntime.getActiveModelKey() === paths.gguf ? localRuntime.activeSlotTokens() : null
  return running ?? Math.floor(paths.ctxSize / paths.parallel)
}

// ── Recap pre-emption ────────────────────────────────────────────────────────────────────────────────
// INV-PREEMPT: while a user-facing summary is in flight, no background local stream runs. Starting one
// fails every background stream at once with LOCAL_PREEMPTED_MESSAGE, and a background stream started
// meanwhile fails the same way before any engine work. Background callers wait for
// whenLocalInteractiveIdle() and resend; they never retry on their own schedule.
export const LOCAL_PREEMPTED_MESSAGE = 'Background on-device work paused for a meeting recap.'
/** Quiet window (ms) held after an interactive local turn on <=16 GiB hosts so background Brain extraction does not evict the warm KV prompt cache between back-to-back turns. */
export const CONSTRAINED_LOCAL_FOREGROUND_QUIET_MS = 20_000
const CONSTRAINED_LOCAL_RAM_CEILING_BYTES = 16 * 1024 * 1024 * 1024
let interactiveSummaries = 0
let summariesHoldingSlot = 0 // meeting summaries on the engine, which may run on into the next meeting
let activeInteractiveLocal = 0
let lastInteractiveLocalAtMs = 0
let idleWaiters: Array<() => void> = []
let foregroundWaiters: Array<() => void> = []
const backgroundPreemptions = new Set<() => void>()

export function isLocalPreemption(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message === LOCAL_PREEMPTED_MESSAGE
}

/** Remaining ms in the foreground KV-cache quiet window (0 on >16 GiB machines or once elapsed). */
export function localForegroundQuietRemainingMs(
  now = performance.now(),
  totalMemoryBytes = totalmem(),
  quietMs = CONSTRAINED_LOCAL_FOREGROUND_QUIET_MS
): number {
  if (lastInteractiveLocalAtMs <= 0 || quietMs <= 0) return 0
  if (totalMemoryBytes > CONSTRAINED_LOCAL_RAM_CEILING_BYTES) return 0
  return Math.max(0, quietMs - Math.max(0, now - lastInteractiveLocalAtMs))
}

/** Test seam: clears the recorded foreground quiet timestamp. */
export function resetLocalInteractiveQuietForTests(): void {
  lastInteractiveLocalAtMs = 0
  activeInteractiveLocal = 0
}

/** Resolves once no user-facing local summary is in flight (immediately when none is). */
export function whenLocalInteractiveIdle(): Promise<void> {
  if (interactiveSummaries === 0) return Promise.resolve()
  return new Promise((resolve) => idleWaiters.push(resolve))
}

function whenNoInteractiveLocalActive(): Promise<void> {
  if (activeInteractiveLocal === 0) return Promise.resolve()
  return new Promise((resolve) => foregroundWaiters.push(resolve))
}

/** Resolves once no interactive local turn is in flight AND the constrained-RAM KV-cache quiet hold has elapsed. */
export async function whenLocalBackgroundReady(opts?: {
  quietMs?: number
  totalMemoryBytes?: number
  signal?: AbortSignal
}): Promise<void> {
  for (;;) {
    if (opts?.signal?.aborted) return
    await whenLocalInteractiveIdle()
    if (opts?.signal?.aborted) return
    await whenNoInteractiveLocalActive()
    if (opts?.signal?.aborted) return
    const remaining = localForegroundQuietRemainingMs(performance.now(), opts?.totalMemoryBytes, opts?.quietMs)
    if (remaining <= 0) return
    try {
      await delay(remaining, undefined, { ref: false, signal: opts?.signal })
    } catch {
      return
    }
  }
}

function beginInteractiveSummary(): () => void {
  interactiveSummaries++
  for (const preempt of [...backgroundPreemptions]) preempt()
  let released = false
  return () => {
    if (released) return
    released = true
    interactiveSummaries--
    if (interactiveSummaries > 0) return
    const waiters = idleWaiters
    idleWaiters = []
    for (const resolve of waiters) resolve()
  }
}

function boundedLocalSystem(system: string): string {
  if (system.length <= LOCAL_SYSTEM_CHAR_CAP) return system
  const marker = '\n\n[Local system context truncated to fit the on-device model.]\n\n'
  const contentBudget = LOCAL_SYSTEM_CHAR_CAP - marker.length
  const head = Math.ceil(contentBudget / 2)
  return system.slice(0, head) + marker + system.slice(-(contentBudget - head))
}

/**
 * Métis Local provider strategy (PLAN.md §4.2/§4.3) — a thin shim over streamOpenAI: the llama-server
 * sidecar speaks the same OpenAI-compatible /v1/chat/completions surface openai.ts already talks to, so
 * this module's only job is (1) making sure the sidecar is running against the configured model, (2)
 * injecting the per-session sidecar key instead of a stored API key, and (3) pinning the llama-server slot
 * for the request's mode so per-slot prompt caching (cache_prompt) actually reuses the transcript prefix.
 * `opts.model` is the configured local-models.ts manifest id — index.ts resolves it from
 * settings.localLlm.modelId (not the generic per-provider model picker), see local-routing.ts.
 *
 * Async start must not block returning a handle: attempt() in index.ts stores the returned StreamHandle
 * synchronously before any await here runs, so a synchronous throw would never be catchable by it — errors
 * are reported via handlers.onError instead, exactly like openai.ts's own async-body pattern (its `custom`
 * baseURL guard fires onError via queueMicrotask for the same reason).
 */

/**
 * Ensure the sidecar is running against `modelId`. Extracted out of streamLocal so index.ts's local:prewarm
 * handler (PLAN.md §4.4's pre-warm path, Rock 5) can reach the EXACT same start logic without duplicating
 * it — both callers must resolve the same manifest paths and go through the same local-runtime.ts start()
 * call. Always delegates the running/starting/switch decision to start() itself (F2 hardening: start() is
 * idempotent per-model — a no-op when this exact model is already running, an in-flight-await when a start
 * is already underway, and a stop-then-restart when a DIFFERENT model is requested — so early-returning on
 * isRunning() here was both redundant and the thing that let a model switch never actually happen).
 * Re-verifies the model files' sha256 against the manifest (F5 hardening) before starting whenever the
 * requested GGUF isn't the one already active: either a COLD start (state 'stopped') or a model SWITCH
 * requested while the runtime is already running/starting (G2 hardening — getState() alone can't see a
 * switch, since it stays 'running'/'starting' throughout; getActiveModelKey() is what catches the new,
 * not-yet-verified GGUF). A warm request for the SAME model that's already active/starting skips the
 * re-hash — never on every live-meeting request against an unchanged model. A mismatch throws and start()
 * is never reached, so a corrupt file never reaches llama-server.
 */
export async function ensureLocalRuntimeStarted(
  modelId: string,
  canStartSpeculatively?: () => boolean,
  // M2-0460: only the HK-M hook's model start holds this token; it marks that start and lifts nothing (qa-hk-m.ts).
  ramFloorOverride?: HkMRamFloorOverride
): Promise<void> {
  // Only unattended callers pass this gate. A real user request deliberately omits it, so an import
  // cannot turn a requested local answer into a silent no-op. Check both before costly verification and
  // again immediately before start: an import can begin while the integrity read is in flight.
  if (canStartSpeculatively?.() === false) return
  const paths = resolveLocalModelPaths(modelId)
  if (localRuntime.getState() === 'stopped' || localRuntime.getActiveModelKey() !== paths.gguf) {
    // Passed only when present, so every other caller's verification call is unchanged.
    await (ramFloorOverride ? verifyIntegrity(modelId, ramFloorOverride) : verifyIntegrity(modelId))
  }
  if (canStartSpeculatively?.() === false) return
  // The multimodal projector is never loaded. Screen asks are on-device OCR text.
  await localRuntime.start({
    gguf: paths.gguf,
    mmproj: paths.mmproj,
    ctxSize: paths.ctxSize,
    parallel: paths.parallel,
    gpuLayers: paths.gpuLayers
  })
}

export type LocalEngine = 'llama' | 'apple'

/**
 * Which engine serves THIS local request. The Apple Foundation Models engine (fm-runtime.ts, macOS 27+)
 * takes text whenever Apple Intelligence is live on the machine — faster on-device model,
 * zero extra RAM, no weights to load. There is no local vision model. Every "no" answer — wrong
 * platform, no binary, Apple Intelligence off, crash budget exhausted, METIS_DISABLE_APPLE_FM=1 — lands
 * on 'llama', so Windows and macOS 26 behavior is byte-identical to before this engine existed.
 */
export async function pickLocalEngine(_mode: AskMode, promptChars = 0, outputTokens = 0): Promise<LocalEngine> {
  // Qualification: a request Apple's window cannot hold goes to llama-server rather than failing there.
  if (Math.ceil(promptChars / LOCAL_CHARS_PER_TOKEN) + outputTokens > FM_CONTEXT_TOKENS) return 'llama'
  if (fmRuntime.disabledByEnv() || !fmRuntime.supported()) return 'llama'
  if (fmRuntime.getState() === 'unavailable') return 'llama'
  const availability = await fmRuntime.probeAvailability()
  return availability.available ? 'apple' : 'llama'
}

/** What Settings says about the Apple engine. 'unlicensed' is the one state only the owner can fix. */
export async function appleEngineStatus(): Promise<AppleEngineStatus> {
  if (!fmRuntime.supported()) return 'unsupported'
  if (fmRuntime.disabledByEnv()) return 'disabled'
  const availability = await fmRuntime.probeAvailability()
  if (availability.available) return 'available'
  return availability.reason === fmRuntime.FM_UNLICENSED_REASON ? 'unlicensed' : 'unavailable'
}

/**
 * Engine-aware prewarm used by index.ts's local:prewarm handler. Apple engine: model residency is
 * OS-managed, so the win is just having `fm serve` up + the model mapped before the first real suggest —
 * no per-slot KV pinning exists to warm. Llama engine: the original path, verbatim (markActivity before
 * ensure, then the slot-0 cache_prompt prefill).
 */
export async function prewarmLocal(
  modelId: string,
  messages: Array<{ role: string; content: string }>,
  canStartSpeculatively?: () => boolean,
  purpose: 'suggest' | 'summary' = 'suggest'
): Promise<void> {
  // A summary warm must land on the engine and slot the recap itself will use, so it is qualified with
  // the same prompt size and answer budget the recap request carries.
  const engine =
    purpose === 'summary'
      ? await pickLocalEngine(
          'summary',
          messages.reduce((n, m) => n + m.content.length, 0),
          LOCAL_OUTPUT_TOKEN_BUDGETS.summary
        )
      : await pickLocalEngine('suggest')
  if (engine === 'apple') {
    // Engine selection is async. Recheck after it, directly before loading fm serve, so a concurrent
    // import can defer this best-effort warm without affecting the later user-initiated request.
    if (canStartSpeculatively?.() === false) return
    await fmRuntime.start()
    if (canStartSpeculatively?.() === false) return
    fmRuntime.markActivity()
    fmRuntime.prewarm(messages)
    return
  }
  if (canStartSpeculatively?.() === false) return
  localRuntime.markActivity()
  await ensureLocalRuntimeStarted(modelId, canStartSpeculatively)
  if (canStartSpeculatively?.() === false) return
  if (purpose === 'summary') localRuntime.prewarm(messages, 1)
  else localRuntime.prewarm(messages)
}

export function streamLocal(opts: StreamOptions): StreamHandle {
  let aborted = false
  // MQA-322: a tail-only recap loses earlier decisions and owners. Reject before any engine work,
  // leaving the full source untouched. Defer delivery so callers can register/abort the handle first.
  if (opts.req.mode === 'summary' && (opts.req.transcript?.length ?? 0) > LOCAL_SUMMARY_TRANSCRIPT_CHAR_CAP) {
    queueMicrotask(() => {
      if (aborted) return
      opts.handlers.onError(
        'This transcript is too long to summarize locally without omitting earlier discussion. ' +
          'Use a shorter transcript, or explicitly choose a cloud provider in Settings → AI. ' +
          'Métis will not send this local request to the cloud automatically.'
      )
    })
    return {
      abort: () => {
        aborted = true
      }
    }
  }
  const background = opts.background === true
  if (background && interactiveSummaries > 0) {
    queueMicrotask(() => {
      if (!aborted) opts.handlers.onError(LOCAL_PREEMPTED_MESSAGE)
    })
    return {
      abort: () => {
        aborted = true
      }
    }
  }
  const releaseInteractive = !background && opts.req.mode === 'summary' ? beginInteractiveSummary() : () => {}
  if (!background) activeInteractiveLocal += 1
  let inner: StreamHandle | null = null
  // Engine-owned release for the beginStream()/endStream() pairing (switch-kill hardening on llama;
  // idle/teardown accounting on fm). Set by whichever engine actually attaches a stream, fired exactly
  // once by onDone/onError/abort. While llama holds this, local-runtime.ts's start() defers rather than
  // SIGKILL the sidecar out from under the request on a model switch.
  let release: (() => void) | null = null
  const releaseStream = (): void => {
    if (!release) return
    const r = release
    release = null
    r()
  }
  // Terminal release of everything this request holds: its engine stream, its interactive-summary hold
  // and its pre-emption registration. Fired at most once by onDone/onError/abort/start failure.
  let preempt: (() => void) | null = null
  let settled = false
  let holdsSlot = false
  const settle = (): void => {
    if (settled) return
    settled = true
    releaseStream()
    releaseInteractive()
    if (holdsSlot) summariesHoldingSlot--
    if (!background) {
      lastInteractiveLocalAtMs = performance.now()
      activeInteractiveLocal = Math.max(0, activeInteractiveLocal - 1)
      if (activeInteractiveLocal === 0 && foregroundWaiters.length > 0) {
        const waiters = foregroundWaiters
        foregroundWaiters = []
        for (const w of waiters) w()
      }
    }
    if (preempt) backgroundPreemptions.delete(preempt)
  }
  if (background) {
    preempt = () => {
      if (aborted) return
      aborted = true
      inner?.abort()
      settle()
      opts.handlers.onError(LOCAL_PREEMPTED_MESSAGE)
    }
    backgroundPreemptions.add(preempt)
  }

  // These local modes carry all current context in transcript/screenshot + prompt. Generic chat history
  // is unrelated stale input here and is unbounded at the IPC schema, so never let it consume the fixed
  // context budget — identical bounds on both engines so an engine hop never changes what the model sees.
  const localReq = opts.req.history.length > 0 ? { ...opts.req, history: [] } : opts.req
  const localSystem = boundedLocalSystem(opts.system)
  const maxOutputTokens =
    opts.maxOutputTokens ??
    (opts.req.mode === 'suggest'
      ? LOCAL_OUTPUT_TOKEN_BUDGETS.suggest
      : opts.req.mode === 'summary'
        ? LOCAL_OUTPUT_TOKEN_BUDGETS.summary
        : LOCAL_OUTPUT_TOKEN_BUDGETS.vision)

  // Re-arm the engine's 15-minute idle-stop countdown when the response finishes (success or error), not
  // just when it starts — a long-running stream would otherwise let the idle timer, armed only at start,
  // fire mid-stream on an unrelated schedule.
  const wrapHandlers = (markActivity: () => void): StreamOptions['handlers'] => ({
    ...opts.handlers,
    onDone: (u, completion) => {
      settle()
      markActivity()
      opts.handlers.onDone(
        { ...u, cacheStatus: 'n/a', cacheRead: undefined, cacheWrite: undefined, cacheUncached: undefined },
        completion
      )
    },
    onError: (message) => {
      settle()
      markActivity()
      opts.handlers.onError(message)
    }
  })

  const runLlama = async (): Promise<void> => {
    await ensureLocalRuntimeStarted(opts.model)
    if (aborted) return // caller aborted while the sidecar was still starting — never start a stream
    localRuntime.markActivity()
    // Suggest and summary pin the SAME slots the pre-warm path (Rock 5) targets, so cache_prompt
    // actually hits on the real request. Mid-meeting answer/vision requests (carrying a live transcript)
    // pin slot 1 so they never evict slot 0's live copilot KV cache.
    const llamaSlotOptions =
      opts.req.mode === 'suggest'
        ? { id_slot: 0, cache_prompt: true }
        : opts.req.mode === 'summary' || (Boolean(opts.req.transcript) && summariesHoldingSlot === 0)
          ? { id_slot: 1, cache_prompt: true }
          : { cache_prompt: true } // any free slot: a question never waits behind a summary for slot 1
    if (!background && (opts.req.mode === 'summary' || opts.req.mode === 'recap')) {
      summariesHoldingSlot++
      holdsSlot = true
    }
    const streamGeneration = localRuntime.beginStream()
    release = () => localRuntime.endStream(streamGeneration)
    inner = streamOpenAI({
      ...opts,
      baseURL: localRuntime.baseURL(),
      apiKey: localRuntime.sessionKey(),
      req: localReq,
      system: localSystem,
      maxOutputTokens,
      llamaSlotOptions,
      handlers: wrapHandlers(() => localRuntime.markActivity())
    })
  }

  const runApple = async (): Promise<void> => {
    await fmRuntime.start()
    if (aborted) return
    fmRuntime.markActivity()
    fmRuntime.beginStream()
    release = () => fmRuntime.endStream()
    inner = streamOpenAI({
      ...opts,
      baseURL: fmRuntime.baseURL(),
      // `fm serve` has no auth surface (see fm-runtime.ts module doc) — the SDK requires a non-empty
      // string, and this placeholder never leaves the loopback interface.
      apiKey: 'fm-loopback',
      model: fmRuntime.FM_SYSTEM_MODEL,
      req: localReq,
      system: localSystem,
      maxOutputTokens,
      // llama-server-specific cache pinning must never reach fm serve — unknown body fields are the
      // classic strict-parser 400.
      llamaSlotOptions: undefined,
      handlers: wrapHandlers(() => fmRuntime.markActivity())
    })
  }

  void (async () => {
    try {
      // Only a summary is qualified against Apple's window: it is the request that can outgrow it, and
      // suggest keeps its established engine choice.
      const summary = opts.req.mode === 'summary'
      const promptChars = summary
        ? localSystem.length + (localReq.transcript?.length ?? 0)
        : localReq.prompt.length > 2000
          ? localSystem.length + localReq.prompt.length
          : 0
      if ((await pickLocalEngine(opts.req.mode, promptChars, summary ? maxOutputTokens : 0)) === 'apple') {
        try {
          await runApple()
          return
        } catch (err) {
          // The Apple engine failed to START (stream errors after start report via handlers, never throw
          // here) — no tokens were sent, so falling back to llama-server is lossless. probeAvailability's
          // cache said yes but the live spawn said no (e.g. Apple Intelligence toggled off mid-session).
          if (aborted) return
          releaseStream()
          mainLog.warn('[local] apple engine failed to start — falling back to llama-server', errMsg(err))
        }
      }
      await runLlama()
    } catch (err) {
      settle()
      if (!aborted) opts.handlers.onError(errMsg(err))
    }
  })()

  return {
    abort: () => {
      aborted = true
      inner?.abort()
      // openai.ts's onError is suppressed once controller.signal.aborted is true, so it will never call
      // releaseStream() for us on this path — release here so a Cancel/superseded-ask abort doesn't leave
      // the sidecar permanently marked busy and block every future model switch.
      settle()
      // Accepted behavior (audit risk, by design): if the sidecar is still starting when this fires, the
      // in-flight ensureLocalRuntimeStarted()/start() call is NOT cancelled — it runs to completion and the
      // sidecar stays up, reclaimed later by the normal 15-minute idle-stop rather than torn down here.
      // Cancelling a mid-spawn llama-server process isn't worth the complexity for what's already a rare,
      // best-effort UX cancel (Cancel button / a new ask superseding this one).
    }
  }
}
