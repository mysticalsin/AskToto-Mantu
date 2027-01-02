import type { AskMarks } from '@shared/ask-marks'
import { contextRecord } from '@shared/context-authority'
import type { ContextManifestEntry } from '@shared/context-manifest'
import type { AskStart } from '@shared/ipc'
import { boundAskHistory } from '@shared/ask-history'
import { redactSecrets } from '@shared/redact'
import { SESSION_CONTEXT_DEFAULT_TAIL, STALE_CLAIM_MESSAGE, TRANSCRIPT_SLOT } from '@shared/session-context-request'
import { ownerTypedResearchQuery } from '../../brain/research-query'
import type { ContextHandle, FrameKey, MeetingContextRegistry } from './meeting-context-registry'
import { consumeReleasedTrigger } from './deferred-quiet-card'
import { fillSlots, lastThemText, transcriptBlockOrigin, transcriptTailText } from './transcript-text'

/** Shown instead of an answer that would have been built from nothing. */
export const NO_CONVERSATION_MESSAGE = 'Métis has no live conversation to use yet. Start listening, then ask again.'
/** Shown instead of an answer built from a context that is no longer in force. */
export const STALE_CONVERSATION_MESSAGE = 'The conversation changed while this answer was starting. Ask again.'
/** A suggestion cannot be built from renderer-supplied text any more; the request must name its context. */
export const MISSING_CONTEXT_MESSAGE = 'Could not start the answer.'

export interface AskContextDeps {
  readonly registry: Pick<MeetingContextRegistry, 'acquire'>
  /** The sender's frame, from the IPC event (never from the payload). */
  readonly frame: FrameKey | null | undefined
  /** `settings.redactSensitive`: strip high-confidence secrets from captured speech before it leaves the device. */
  readonly redact: boolean
  /** Signed-in owner when the meeting context has already closed. A live handle wins. */
  readonly ownerId?: string | null
  /** G46: told which records went into the prompt (never their text), for the turn's context manifest. */
  readonly manifest?: { add(entry: ContextManifestEntry): void }
}

/** Modes whose only transcript source used to be the renderer's `transcript` field. Recap and summary keep theirs. */
const MAIN_DERIVED_MODES: ReadonlySet<string> = new Set(['suggest', 'answer', 'vision'])

/**
 * Applies a request's declared conversation context from the main-owned snapshot, in place, and returns the refusal
 * message when the ask must not run. The transcript the renderer may have put on a suggest, answer or vision request is
 * discarded first: only text from a SessionContext snapshot of the ledger main owns reaches the prompt, redacted here,
 * before the request is handed to any provider. Typed text is never touched. Recap and summary requests, whose
 * transcript is the saved meeting, pass through unchanged.
 */
export function applyAskContext(req: AskStart & AskMarks, deps: AskContextDeps, gate: AskContextGate): string | null {
  // CAP-30: the owner's own question, taken BEFORE the transcript is filled into req.prompt below. Research reads this,
  // never req.prompt, so meeting content cannot reach a research tool.
  gate.clear(ownerTypedResearchQuery(req))
  const request = req.context
  req.context = undefined
  if (MAIN_DERIVED_MODES.has(req.mode)) req.transcript = undefined
  if (!request) return req.mode === 'suggest' ? MISSING_CONTEXT_MESSAGE : redactCarried(req, deps)

  const handle = deps.frame ? deps.registry.acquire(deps.frame, request.kind) : null
  const redact = (text: string): string => (deps.redact ? redactSecrets(text) : text)
  let transcript = handle ? redact(transcriptTailText(handle.snapshot, request.tailChars)) : ''
  // The deferral machine hands back the queued question only once quiet has released it.
  // A live transcript wins. Consuming either way moves that card to shown so it cannot leak.
  if (req.outputIntent === 'ambient') {
    const deferred = consumeReleasedTrigger({
      sessionId: handle?.snapshot.scope.sessionId ?? null,
      ownerId: handle?.snapshot.scope.userId ?? deps.ownerId ?? null
    })
    if (deferred && !transcript.trim()) {
      transcript = redact(deferred.transcript)
      const prompt = req.prompt ?? ''
      if (deferred.prompt.trim() && (!prompt.trim() || prompt.includes(TRANSCRIPT_SLOT))) req.prompt = deferred.prompt
    }
  }
  if (request.requireTranscript && !transcript.trim()) return NO_CONVERSATION_MESSAGE
  // With no line from the other side yet, the claim falls back to the bounded transcript, as the renderer used to.
  const claimed = handle ? redact(lastThemText(handle.snapshot, request.tailChars, request.claim)) : ''
  if (request.claim && !claimed) return STALE_CLAIM_MESSAGE
  const lastThem = claimed || transcript
  // Both are captured speech: tagged by who spoke, and data whatever they say.
  req.goalWords = req.prompt
  req.prompt = fillSlots(req.prompt, {
    transcript: contextRecord(handle ? transcriptBlockOrigin(handle.snapshot) : 'other-speaker', transcript),
    lastThem: contextRecord('other-speaker', lastThem)
  })
  if (request.field) req.transcript = transcript
  if (transcript) {
    deps.manifest?.add({
      origin: handle ? transcriptBlockOrigin(handle.snapshot) : 'other-speaker',
      authority: 'data',
      sourceId: 'meeting-transcript',
      bytes: Buffer.byteLength(transcript, 'utf8'),
      via: 'ask'
    })
  }
  if (handle) gate.arm(handle)
  return redactCarried(req, deps)
}

/**
 * The renderer-supplied `transcript` that remains (recap and summary) is redacted exactly as before. The prior turns
 * of the conversation ride along bounded (newest kept first) and redacted by the same switch, so a follow-up
 * reaches the provider with the turn it refers to and never with more than the budget.
 */
function redactCarried(req: AskStart, deps: AskContextDeps): null {
  if (deps.redact && req.transcript) req.transcript = redactSecrets(req.transcript)
  if (req.history.length)
    req.history = boundAskHistory(req.history, { redact: deps.redact ? redactSecrets : undefined })
  return null
}

/**
 * One ask's freshness gate. `refusal()` is asked at every provider dispatch (the first attempt, a retry, or a
 * failover): it is null while the snapshot the prompt was built from is still the one in force, or only the
 * transcript has moved on (the answer is for the moment the user asked), and a message once the session stopped, the
 * meeting changed, or permissions changed since.
 */
export interface AskContextGate {
  arm(handle: ContextHandle): void
  /** Disarms the gate and remembers the owner's own typed question (undefined: this ask is not researched). */
  clear(researchQuestion?: string): void
  /** The owner's question captured by `clear`, before any transcript reached the prompt. */
  researchQuestion(): string | undefined
  refusal(): string | null
  /** The snapshot handle this ask's prompt was built from: its queue turn and its publish checks come from it. */
  handle(): ContextHandle | null
}

export function createAskContextGate(): AskContextGate {
  let armed: ContextHandle | null = null
  let question: string | undefined
  return {
    arm: (next) => {
      armed = next
    },
    clear: (researchQuestion) => {
      armed = null
      question = researchQuestion
    },
    researchQuestion: () => question,
    refusal: () => (armed?.check().state === 'stale' ? STALE_CONVERSATION_MESSAGE : null),
    handle: () => armed
  }
}

/** The text a local pre-warm uses: what the caller named, or (a live-meeting warm) the tail of main's own ledger. */
export function prewarmText(
  payload: { text?: string; live?: true },
  deps: Pick<AskContextDeps, 'registry' | 'frame'>
): string {
  if (!payload.live) return payload.text ?? ''
  const handle = deps.frame ? deps.registry.acquire(deps.frame, 'conversation') : null
  return handle ? transcriptTailText(handle.snapshot, SESSION_CONTEXT_DEFAULT_TAIL) : ''
}
