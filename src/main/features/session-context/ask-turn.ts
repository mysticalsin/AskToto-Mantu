import { ContractError } from '@shared/kernel/contract-data'
import { AttachmentSendError } from '@shared/attachments'
import { IPC } from '@shared/ipc'
import { isModeSkillIntegrityError } from '@shared/mode-skills'
import type { CounterMetricId } from '@shared/responsiveness-metrics'
import type { QuietAction, QuietOutputChannel } from '@shared/quiet-mode-settings'
import { anchorOf, createTurnLedger, type AskGoal, type HandoffPlan, type TurnLedger } from './ask-handoff'
import { queueDeferredTrigger } from './deferred-quiet-card'
import type { AskJob, ContextHandle } from './meeting-context-registry'

/** Shown when the context an answer was built from went stale while it was running (stop, permissions, meeting end). */
export const STALE_ANSWER_MESSAGE = 'The conversation changed, so this answer was stopped. Ask again.'
export const ANSWER_TIMEOUT_MESSAGE = 'This answer took too long and was stopped. Try again.'
/** Shown instead of silently ignoring a third request while one answer runs and two more are waiting. */
export const QUEUE_BUSY_MESSAGE = 'Métis is still working on earlier requests. Try again in a moment.'

/** What a request that could not start tells the renderer: a skill integrity failure or a refused composer attachment (G54, owner-safe copy) names itself, the rest do not. */
export const askStartFailureMessage = (err: unknown): string =>
  isModeSkillIntegrityError(err) || err instanceof AttachmentSendError
    ? err instanceof Error
      ? err.message
      : String(err)
    : 'Could not start the answer.'

/** A live suggestion that has not landed in this long is no longer about the moment it was asked in. */
export const SUGGEST_JOB_TIMEOUT_MS = 30_000
/** Answers outlive the queue default: deep reasoning and recaps legitimately stream for minutes. */
export const ANSWER_JOB_TIMEOUT_MS = 240_000

/**
 * Why a turn ended without a terminal event of its own. `cancelled` (the renderer already let go) and `superseded`
 * (a deep stage took over the turn, G29) are silent.
 */
export type TurnStopReason = 'cancelled' | 'superseded' | 'stale' | 'timeout' | 'closed' | 'full'

const MESSAGES: Record<Exclude<TurnStopReason, 'cancelled' | 'superseded'>, string> = {
  stale: STALE_ANSWER_MESSAGE,
  closed: STALE_ANSWER_MESSAGE,
  timeout: ANSWER_TIMEOUT_MESSAGE,
  full: QUEUE_BUSY_MESSAGE
}

export function stopReasonOf(error: unknown): TurnStopReason {
  if (!(error instanceof ContractError)) return 'stale'
  switch (error.code) {
    case 'QUEUE_FULL':
      return 'full'
    case 'TASK_TIMEOUT':
      return 'timeout'
    case 'QUEUE_CLOSED':
    case 'SESSION_STOPPED':
      return 'closed'
    case 'TASK_CANCELLED':
      return 'cancelled'
    default:
      return 'stale'
  }
}

/** One ask's right to publish. Every event bound for the renderer goes through `send`; a stale turn sends nothing. */
export interface AskTurn {
  /** Publishes one renderer event while this turn is current. Returns false (and sends nothing) once it is not. */
  send(channel: string, payload: unknown): boolean
}

/**
 * Whether this answer is built from the screen: asked from it, or screen text is in the request. Reads the live
 * request, because main attaches screen text after the ask has taken its place in the queue.
 */
function usesScreenOf(request: AskTurnRequest): () => boolean {
  const ask: object = request.ask ?? {}
  const has = (key: string): boolean => !!(ask as Record<string, unknown>)[key]
  // Main turns a vision ask into a text one and drops its image, so what it was asked from is read now.
  const asked = request.mode === 'vision' || has('image') || has('wantsScreenContext')
  return () =>
    asked ||
    has('screenContext') ||
    has('visionImage') ||
    // A screen snapshot the owner attached or granted rides inside the prompt.
    !!request.ask?.prompt?.includes('<context-data origin="screen"')
}

/** What a main-owned ask observer sees after a stream event reaches its renderer. */
export type AskTurnObservation =
  | { readonly type: 'begin'; readonly id: string; readonly mode: string }
  | { readonly type: 'event'; readonly id: string; readonly channel: string; readonly payload: unknown }
  | { readonly type: 'cancel'; readonly id: string }

export interface AskTurnsDeps {
  /** Delivers one event to the window that owns the ask. */
  send(channel: string, payload: unknown): void
  /** Observes answer flow without being able to change renderer delivery. */
  observe?(event: AskTurnObservation): void
  /** The in-flight asks' abort handles (the main process's `streams` map): a stopped turn aborts its provider stream. */
  streams: {
    get(id: string): { abort(): void } | undefined
    delete(id: string): unknown
  }
  /** The fast-to-deep turn ledger (G29). One is created when none is given. */
  ledger?: TurnLedger
  /** Counts only (G12). A sink that throws never affects an ask. */
  metrics?: { increment(id: CounterMetricId): void }
  /** Re-checks ambient output before work and before every stream event. Direct asks never call this. */
  quietAction?: (channel: QuietOutputChannel, prepared?: boolean) => QuietAction
}

export interface AskTurnRequest {
  readonly id: string
  readonly mode: string
  /** `ambient` is reserved for unsolicited suggestions and wrap-up nudges, `prepared` for one written unseen. */
  readonly outputIntent?: AskGoal['outputIntent']
  /** The meeting snapshot the prompt was built from, or null when the ask has no live meeting behind it. */
  readonly handle: ContextHandle | null
  /**
   * The ask's goal (G29). Given, the ask joins the turn ledger: a deeper ask of a live fast stage becomes the second
   * stage of that turn and supersedes the first. Absent, the ask is queued exactly as before.
   */
  readonly ask?: AskGoal
}

export interface AskTurns {
  /**
   * Waits for this ask's turn on its meeting's SessionQueue. Resolves with the turn once it may run, or with null
   * when it never will: cancelled while waiting (silent), refused because the queue is full, or outdated before its
   * turn came (the renderer is told once, with a message). An ask with no live meeting runs straight away.
   */
  begin(request: AskTurnRequest): Promise<AskTurn | null>
  /** The renderer cancelled: abort the stream, free the queue slot, tell nobody. */
  cancel(id: string): void
  /** The ask failed before or outside its stream (a start failure, a gate refusal): one error to the renderer, slot freed. */
  fail(id: string, message: string): void
}

interface Entry {
  readonly id: string
  readonly outputIntent: NonNullable<AskGoal['outputIntent']>
  readonly quietChannel: QuietOutputChannel
  state: 'queued' | 'running' | 'ended'
  /** The terminal answer went out (G29: a delivered stage may be handed off). */
  delivered: boolean
  release: (() => void) | null
  settleBegin: (turn: AskTurn | null) => void
}

export function createAskTurns(deps: AskTurnsDeps): AskTurns {
  const entries = new Map<string, Entry>()
  const ledger = deps.ledger ?? createTurnLedger()
  const count = (id: CounterMetricId): void => {
    try {
      deps.metrics?.increment(id)
    } catch {
      // a metric must never affect an ask
    }
  }

  const observe = (event: AskTurnObservation): void => {
    try {
      deps.observe?.(event)
    } catch {
      // An ask observer must never change ask delivery.
    }
  }
  const publish = (id: string, channel: string, payload: unknown): void => {
    deps.send(channel, payload)
    observe({ type: 'event', id, channel, payload })
  }

  const finish = (entry: Entry): void => {
    if (entry.state === 'ended') return
    entry.state = 'ended'
    ledger.settle(entry.id, entry.delivered ? 'delivered' : 'ended')
    if (entries.get(entry.id) === entry) entries.delete(entry.id)
    entry.settleBegin(null)
    entry.release?.()
  }

  const stop = (entry: Entry, reason: TurnStopReason): void => {
    if (entry.state === 'ended') return
    finish(entry)
    try {
      deps.streams.get(entry.id)?.abort()
      deps.streams.delete(entry.id)
    } catch {
      // a stream that cannot be stopped must not keep the slot
    }
    if (reason === 'cancelled' || reason === 'superseded') {
      observe({ type: 'cancel', id: entry.id })
    } else {
      publish(entry.id, IPC.streamError, { id: entry.id, message: MESSAGES[reason] })
    }
  }

  const quietChannelFor = (request: AskTurnRequest): QuietOutputChannel =>
    request.mode === 'suggest' ? 'proactiveSuggestion' : 'autoAnswerCard'

  /** The question main already filled onto this ask, plus the trigger kind when the ask carries one. */
  const deferredCardOf = (
    ask: AskGoal | undefined
  ): { prompt: string; transcript: string; kind: 'question' | 'objection' | undefined } => {
    let transcript = ''
    if (ask && 'transcript' in ask) {
      const value = ask.transcript
      if (typeof value === 'string') transcript = value
    }
    let kind: 'question' | 'objection' | undefined
    if (ask && 'triggerKind' in ask) {
      const value = ask.triggerKind
      if (value === 'question' || value === 'objection') kind = value
    }
    return { prompt: ask?.prompt ?? '', transcript, kind }
  }

  const quietAction = (entry: Pick<Entry, 'outputIntent' | 'quietChannel'>): QuietAction =>
    entry.outputIntent === 'direct'
      ? 'allow'
      : (deps.quietAction?.(entry.quietChannel, entry.outputIntent === 'prepared') ?? 'allow')

  const endQuietTurn = (entry: Entry): void => {
    if (entry.state === 'ended') return
    finish(entry)
    try {
      deps.streams.get(entry.id)?.abort()
      deps.streams.delete(entry.id)
    } catch {
      // A quiet transition must still close the renderer turn if a provider cannot be aborted.
    }
    deps.send(IPC.streamDone, { id: entry.id })
  }

  /**
   * Joins the ask to the turn ledger. A deeper ask that keeps a live fast stage's identity takes over that turn: the
   * fast stage is stopped silently (its slot freed before the deep stage queues) or, if it already delivered, its
   * output is retired so a later correction names the deep output only (G29).
   */
  const joinTurn = (request: AskTurnRequest, ask: AskGoal): void => {
    const plan: HandoffPlan = ledger.open({ id: request.id, ...ask }, anchorOf(request.handle))
    if (plan.kind === 'fresh') {
      if (plan.refused) count('handoff_refused')
      return
    }
    count('handoff_started')
    count('handoff_superseded')
    const previous = entries.get(plan.supersedes)
    if (previous) stop(previous, 'superseded')
    else if (plan.supersededOutcome === 'running') {
      try {
        deps.streams.get(plan.supersedes)?.abort()
        deps.streams.delete(plan.supersedes)
      } catch {
        // a stream that cannot be stopped must not keep the new stage from starting
      }
    }
    request.handle?.retireOutput(plan.supersedes)
  }

  const turnFor = (entry: Entry, job: AskJob, handle: ContextHandle): AskTurn => ({
    send(channel, payload) {
      if (entry.state !== 'running') return false
      if (quietAction(entry) !== 'allow') {
        endQuietTurn(entry)
        return false
      }
      if (job.check().state === 'stale') {
        stop(entry, 'stale')
        return false
      }
      publish(entry.id, channel, payload)
      // A delivered answer is remembered against the lines it read, so a later correction can name it (G15).
      if (channel === IPC.streamDone) {
        entry.delivered = true
        handle.recordOutput(entry.id)
      }
      if (channel === IPC.streamDone || channel === IPC.streamError) finish(entry)
      return true
    }
  })

  return {
    begin(request) {
      const { id, mode, handle } = request
      const outputIntent = request.outputIntent ?? request.ask?.outputIntent ?? 'direct'
      const quietChannel = quietChannelFor(request)
      const quiet = quietAction({ outputIntent, quietChannel })
      if (quiet !== 'allow') {
        // Close the renderer turn so nothing is on screen while quiet. Defer queues the question in the
        // deferral machine. Drop does not. The machine releases it when quiet ends, unless a share is on.
        // A card prepared unseen was not going to show, so nothing is owed for it later.
        if (quiet === 'defer' && outputIntent === 'ambient') {
          queueDeferredTrigger({
            ...deferredCardOf(request.ask),
            channel: quietChannel,
            sessionId: request.handle?.snapshot.scope.sessionId,
            ownerId: request.handle?.snapshot.scope.userId
          })
        }
        deps.send(IPC.streamDone, { id })
        ledger.settle(id, 'ended')
        return Promise.resolve(null)
      }
      if (request.ask) joinTurn(request, request.ask)
      const previous = entries.get(id)
      if (previous) stop(previous, 'cancelled')
      observe({ type: 'begin', id, mode })
      if (!handle) {
        // Registered like a queued turn so cancel(id) can end it: with no entry a cancelled handle-less turn
        // stayed open and could still publish.
        const entry: Entry = {
          id,
          outputIntent,
          quietChannel,
          state: 'running',
          delivered: false,
          release: null,
          settleBegin: () => {}
        }
        entries.set(id, entry)
        return Promise.resolve<AskTurn>({
          send(channel, payload) {
            if (entry.state === 'ended') return false
            if (quietAction(entry) !== 'allow') {
              endQuietTurn(entry)
              return false
            }
            publish(id, channel, payload)
            if (channel === IPC.streamDone) {
              entry.delivered = true
              finish(entry)
            } else if (channel === IPC.streamError) {
              finish(entry)
            }
            return true
          }
        })
      }
      return new Promise<AskTurn | null>((settleBegin) => {
        const entry: Entry = {
          id,
          outputIntent,
          quietChannel,
          state: 'queued',
          delivered: false,
          release: null,
          settleBegin
        }
        entries.set(id, entry)
        handle
          .enqueue(
            (job) =>
              new Promise<void>((release) => {
                entry.release = release
                // Cancelled or outdated while it waited: its turn comes and goes without work.
                if (entry.state === 'ended') return release()
                entry.state = 'running'
                job.signal.addEventListener('abort', () => stop(entry, stopReasonOf(job.signal.reason)), { once: true })
                if (job.check().state === 'stale') return stop(entry, 'stale')
                settleBegin(turnFor(entry, job, handle))
              }),
            {
              timeoutMs: mode === 'suggest' ? SUGGEST_JOB_TIMEOUT_MS : ANSWER_JOB_TIMEOUT_MS,
              usesScreen: usesScreenOf(request)
            }
          )
          .catch((error: unknown) => stop(entry, stopReasonOf(error)))
      })
    },
    cancel(id) {
      const entry = entries.get(id)
      if (entry) stop(entry, 'cancelled')
      else observe({ type: 'cancel', id })
      ledger.settle(id, 'ended')
    },
    fail(id, message) {
      publish(id, IPC.streamError, { id, message })
      const entry = entries.get(id)
      if (entry) finish(entry)
      ledger.settle(id, 'ended')
    }
  }
}
