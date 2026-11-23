import React, { useRef, useState, type ReactNode, type Ref } from 'react'
import {
  ArrowUp,
  AudioLines,
  ChevronRight,
  LoaderCircle,
  PanelRightClose,
  Pause,
  Pin,
  Play,
  ScrollText,
  ShieldCheck,
  Square
} from 'lucide-react'
import type { MetisCommandState } from '@shared/ipc'
import { RIGHT_EDGE_DRAWER_WIDTH, RIGHT_EDGE_TAB_WIDTH } from '@shared/right-edge-geometry'
import { coachNextFrom, sourceChipLabel, type CoachCard } from '../features/live-coach/coach-next'
import { type RightEdgeCoachMode } from '../lib/right-edge/coaching-mode'
import { RIGHT_EDGE_STRINGS, type RightEdgeStrings } from '../lib/right-edge/strings'
import { ElapsedClock } from './Bar'
import { AttachButton, AttachmentChips, composerDropProps, onComposerPaste } from './ComposerAttachments'
import { MantuMark } from './MantuMark'
import { TaskCardsHost } from './TaskCardsHost'
import { WalkthroughCoachHost } from './WalkthroughCoachCard'

/** Starter prompts in the empty dock: they fill the composer, never send on their own. */
export const SIDECAR_SUGGESTIONS = ['What should I say next?', 'Summarize the last few minutes'] as const

export interface SidecarChatProps {
  /** Controlled by App so the dock uses the existing conversation state and submission route. */
  value?: string
  onChange?: (value: string) => void
  onSubmit?: () => void
  onStop?: () => void
  /** Prevents a second request while the existing route is working. */
  busy?: boolean
  /** True only when the current busy request can actually be cancelled. */
  stoppable?: boolean
  /** Existing answer content, supplied by App rather than recreated in the dock. */
  body?: ReactNode
  inputRef?: Ref<HTMLTextAreaElement>
  /** A keystroke or a pointerdown in the composer: the typing pin (lib/right-edge/pins.ts). */
  onComposerActivity?: () => void
  /** An IME composition started or ended in the composer: the ime pin. */
  onComposingChange?: (composing: boolean) => void
}

/**
 * The edge composer is deliberately controlled. It never owns conversation state or creates a second answer path;
 * App supplies the same input, submit, stop, and answer body as the Bar. Its attachment chips and paperclip talk to
 * main only through the composer-attachments store (G54), which holds ids and names, never file contents.
 */
export function SidecarChat({
  value = '',
  onChange,
  onSubmit,
  onStop,
  busy = false,
  stoppable = false,
  inputRef,
  onComposerActivity,
  onComposingChange
}: SidecarChatProps): JSX.Element {
  const available = typeof onChange === 'function' && typeof onSubmit === 'function'
  const submit = (): void => {
    if (!available || busy) return
    onSubmit()
  }

  return (
    <>
      <AttachmentChips />
      <form
        aria-label="Ask Métis"
        className="right-edge-sidecar__chat"
        data-busy={busy || undefined}
        {...composerDropProps}
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        {/* A real writing surface: a textarea that grows with the text (field-sizing), Shift+Enter for a new line. */}
        <textarea
          ref={inputRef}
          rows={1}
          aria-label="Ask Métis anything"
          className="right-edge-sidecar__chat-input no-drag"
          disabled={!available || busy}
          onChange={(event) => onChange?.(event.target.value)}
          onPaste={onComposerPaste}
          onPointerDown={onComposerActivity}
          onCompositionStart={() => onComposingChange?.(true)}
          onCompositionEnd={() => onComposingChange?.(false)}
          onKeyDown={(event) => {
            onComposerActivity?.()
            // D10: IME uses Enter to commit a composition (isComposing, or keyCode 229 on the keydown it consumes).
            // Sending then would discard the user's in-progress text.
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              event.nativeEvent.keyCode !== 229
            ) {
              event.preventDefault()
              submit()
            }
          }}
          placeholder="Ask Métis anything"
          spellCheck={false}
          value={value}
        />
        <div className="right-edge-sidecar__chat-footer">
          <AttachButton disabled={!available || busy} />
          <span className="right-edge-sidecar__chat-hint" aria-hidden="true">
            Enter to send · Shift+Enter for a new line
          </span>
          <button
            type={busy && stoppable ? 'button' : 'submit'}
            aria-label={busy && stoppable ? 'Stop answer' : 'Ask Métis'}
            title={busy && stoppable ? 'Stop answer' : 'Send'}
            className="right-edge-sidecar__chat-submit no-drag focus-ring"
            data-ready={(!busy && value.trim().length > 0) || undefined}
            disabled={!available || (busy && !stoppable)}
            onClick={busy && stoppable ? onStop : undefined}
          >
            {busy ? (
              stoppable ? (
                <Square size={13} strokeWidth={2.4} fill="currentColor" />
              ) : (
                <LoaderCircle size={16} strokeWidth={1.9} className="right-edge-sidecar__spin" />
              )
            ) : (
              <ArrowUp size={16} strokeWidth={2.2} />
            )}
          </button>
        </div>
      </form>
    </>
  )
}

function DockAction({
  label,
  status,
  onClick,
  disabled,
  active,
  meetingStart,
  children
}: {
  label: string
  status?: string
  onClick: () => void
  disabled?: boolean
  active?: boolean
  meetingStart?: boolean
  children: ReactNode
}): JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active || undefined}
      data-metis-meeting-start={meetingStart ? '' : undefined}
      className={[
        'right-edge-sidecar__action',
        'right-edge-sidecar__action--icon',
        'no-drag',
        'focus-ring',
        active ? 'right-edge-sidecar__action--active' : ''
      ].join(' ')}
      data-action-status={active ? 'active' : status ? 'busy' : 'idle'}
      disabled={disabled}
      onClick={onClick}
      title={status ? `${label}: ${status}` : label}
    >
      <span className="right-edge-sidecar__action-icon" aria-hidden="true">
        {children}
      </span>
      <span className="right-edge-sidecar__action-assist">{status ? `${label}: ${status}` : label}</span>
    </button>
  )
}

function compactLiveNotice(notice: string): string {
  const message = notice.trim()
  if (/^mic silent\b/i.test(message)) return 'Mic silent · check input'
  if (/^microphone input stopped and could not reconnect/i.test(message)) return 'Mic lost · connect a microphone'
  if (/^microphone input stopped\b/i.test(message)) return 'Mic lost · reconnecting'
  if (/another app is using it/i.test(message)) return 'Mic in use by another app'
  if (/^no microphone was found/i.test(message)) return 'No microphone found'
  if (/^could(?: not|n['’]t) start the microphone\b/i.test(message)) return 'Mic unavailable · check access'
  if (/^microphone unavailable\. listening to system audio only\./i.test(message))
    return 'Mic unavailable · system audio only'
  if (/built-in transcription files/i.test(notice)) return 'Transcription repair'
  return notice
}

export type PendingCancelStatus = 'idle' | 'cancelling' | 'cancelled' | 'unavailable'

/** Cancels the opaque pending command (it has no verified preview, so it is never approvable); the status
 *  belongs to the proposal it was asked for and reads 'idle' for any other. */
export function usePendingCommandCancel(commandState: MetisCommandState): {
  status: PendingCancelStatus
  cancel: () => void
} {
  const [pendingCancel, setPendingCancel] = useState<{ proposalId: string | null; status: PendingCancelStatus }>({
    proposalId: null,
    status: 'idle'
  })
  const cancel = (): void => {
    if (!commandState.proposalId) return
    const proposalId = commandState.proposalId
    setPendingCancel({ proposalId, status: 'cancelling' })
    void window.toto
      .cancelMetisCommand({ proposalId, nonce: commandState.nonce })
      .then((result) => setPendingCancel({ proposalId, status: result.ok ? 'cancelled' : 'unavailable' }))
      .catch(() => setPendingCancel({ proposalId, status: 'unavailable' }))
  }
  const status =
    commandState.proposalId !== null && pendingCancel.proposalId === commandState.proposalId
      ? pendingCancel.status
      : 'idle'
  return { status, cancel }
}

/** What the dock's ↗ controls open in the Reader. */
export type SidecarReaderTarget = 'answer' | 'transcript' | 'details'

const ANSWER_PREVIEW_MAX = 140

/** The first readable line of a markdown answer as plain text, at most ANSWER_PREVIEW_MAX characters. Code
 *  blocks and table rows are never a preview line. */
export function rightEdgeAnswerPreview(markdown: string): string {
  let inFence = false
  for (const raw of markdown.split('\n')) {
    const trimmed = raw.trim()
    if (trimmed.startsWith('```')) inFence = !inFence
    if (inFence || !trimmed || trimmed.startsWith('```') || trimmed.startsWith('|')) continue
    const line = trimmed
      .replace(/^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')
      .replace(/\[([^\]]*)\]\([^)]*\)|[*`~]|(?<!\w)_+|_+(?!\w)/g, (_match, label: string | undefined) => label ?? '')
      .trim()
    if (!line) continue
    return line.length > ANSWER_PREVIEW_MAX ? `${line.slice(0, ANSWER_PREVIEW_MAX - 1).trimEnd()}…` : line
  }
  return ''
}

/** The dock's body for an answer on the right edge: a one-line summary. The full answer mounts only in the
 *  Reader (spec v3 §6, RE-L05); the header's Open ↗ opens it there. */
export function RightEdgeAnswerSummary({
  text,
  streaming,
  error,
  strings
}: {
  text: string
  streaming: boolean
  error?: string | null
  strings: RightEdgeStrings
}): JSX.Element {
  const preview = rightEdgeAnswerPreview(error || text)
  return (
    <p className="right-edge-sidecar__summary" data-re-answer-summary>
      {preview || (streaming ? strings.answerPending : strings.answerReady)}
    </p>
  )
}

/** Escape hides the dock whenever it can park, except while an IME composition owns the key (Escape
 *  cancels the composition there and must never hide the dock). */
export function dockEscapeHides(event: { key: string; isComposing: boolean }, canClose: boolean): boolean {
  return event.key === 'Escape' && !event.isComposing && canClose
}

export interface RightEdgeDockActions {
  listening?: boolean
  paused?: boolean
  startedAt?: number
  pausedMs?: number
  pausedAt?: number | null
  onToggleListen?: () => void
  onTogglePause?: () => void
  onTranscript?: () => void
  transcriptShown?: boolean
  capturing?: boolean
  onCapture?: () => void
  /** Opens the existing standalone Intelligence dashboard and reports an honest failure to the dock. */
  onOpenIntelligence?: () => Promise<{ ok: boolean; error?: string }>
  /** Uses the existing Dust-backed Spotlight Ref flow owned by App. */
  onSpotlightRef?: () => void
  /** Makes the existing unavailable path discoverable without implying Dust is connected. */
  spotlightReady?: boolean
  /** Opens the existing history surface owned by App. */
  onHistory?: () => void
  /** A live meeting notice that remains inside the dock instead of leaking from the parked rail. */
  liveNotice?: string | null
  onPin?: () => void
  modelLine?: string
  fallbackNote?: string
  /** Conversation mode or title. Sales, recruitment, and proposal are read from this. */
  meetingCue?: string
  /** A line from an earlier meeting with this person or company. */
  priorMeeting?: string
  /** A line said in the meeting that is happening now. */
  currentMeeting?: string
  /** A Spotlight Ref win, or empty when none was found. */
  spotlightWin?: string
  onSettings?: () => void
  /** Opens long content in the Reader (spec v3 §6): the full answer, the live transcript or the Details. */
  onOpenReader?: (target: SidecarReaderTarget) => void
  /** There are approval or error Details to read. */
  detailsAvailable?: boolean
  /** The ↗ controls' copy (lib/right-edge/strings.ts). */
  readerStrings?: RightEdgeStrings
}

function routeChip(modelLine: string): string {
  const value = modelLine.trim()
  if (!value) return ''
  return /\b(local|on-device|on device)\b/i.test(value) ? 'On device' : 'Cloud'
}

function coachCard(item: CoachCard): JSX.Element {
  return (
    <article
      key={`${item.role}-${item.text}`}
      className="coach-tip"
      data-coach-card={item.role}
      data-coach-source={item.source}
    >
      <p className="coach-card-label">{item.role === 'ask' ? 'Ask' : 'Know'}</p>
      <p className="coach-card-body">{item.text}</p>
      <p className="coach-source">{sourceChipLabel(item.source)}</p>
    </article>
  )
}

export function RightEdgeSidecar({
  open,
  onOpen,
  onClose,
  canClose = true,
  focusSignal = 0,
  commandState = { proposalId: null },
  busy,
  stoppable,
  body,
  listening = false,
  paused = false,
  startedAt,
  pausedMs = 0,
  pausedAt = null,
  onToggleListen,
  onTogglePause,
  onTranscript,
  transcriptShown = false,
  capturing = false,
  liveNotice,
  onPin,
  modelLine = '',
  fallbackNote = '',
  meetingCue = '',
  priorMeeting = '',
  currentMeeting = '',
  spotlightWin = '',
  onOpenReader,
  detailsAvailable = false,
  readerStrings = RIGHT_EDGE_STRINGS.en,
  coach,
  mode
}: {
  open: boolean
  /** Coach surface. Ask and chat are not accepted here. */
  coach?: ReactNode
  mode?: RightEdgeCoachMode
  onOpen: () => void
  onClose: () => void
  /** The dock only offers dismissal when the current overlay state can actually park. */
  canClose?: boolean
  /** Bumped by a summon (hotkey, toggle, tray) so an already-open drawer hands the caret back to the composer. */
  focusSignal?: number
  /** Opaque state only. Main has not supplied a verified action preview in this version. */
  commandState?: MetisCommandState
} & SidecarChatProps &
  RightEdgeDockActions): JSX.Element {
  const coachMode = mode ?? (open ? 'pinned' : 'peek')
  const nextCard = coachNextFrom({
    mode: meetingCue,
    prior: priorMeeting,
    current: currentMeeting,
    spotlight: spotlightWin
  })
  const knowQuotesMeeting =
    nextCard?.cards.some((card) => card.role === 'know' && card.source === 'this-meeting') ?? false
  const pendingCancel = usePendingCommandCancel(commandState)
  const coachRef = useRef<HTMLElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  // D4: an explicit open (a summon bumps focusSignal; a click on the rail tab) focuses the coach in the
  // commit that opens the drawer, never a frame later. A hover reveal opens it without moving focus.
  const focusedSignalRef = useRef(focusSignal)
  const tabOpenRef = useRef(false)
  React.useLayoutEffect(() => {
    if (!open) {
      const back = returnFocusRef.current
      returnFocusRef.current = null
      if (back?.isConnected) back.focus()
      return
    }
    if (focusedSignalRef.current === focusSignal && !tabOpenRef.current) return
    focusedSignalRef.current = focusSignal
    tabOpenRef.current = false
    const from = document.activeElement
    if (from instanceof HTMLElement && from !== coachRef.current) returnFocusRef.current = from
    coachRef.current?.focus()
  }, [open, focusSignal])

  const cancelPendingCommand = pendingCancel.cancel

  const close = (): void => {
    // A proposal with no verified preview must never survive an edge-panel dismissal.
    cancelPendingCommand()
    onClose()
  }

  const pendingCancelStatus = pendingCancel.status
  const status = capturing
    ? 'Capturing screen'
    : listening
      ? paused
        ? 'Paused'
        : 'Listening'
      : busy
        ? 'Thinking'
        : 'Ready'

  return (
    <div
      className={'right-edge-sidecar' + (open ? ' right-edge-sidecar--open' : '')}
      data-re-mode={coachMode}
      data-re-surface={open ? 'island' : 'rest'}
    >
      <button
        type="button"
        data-coach-hit
        aria-label="Open Métis"
        aria-expanded={open}
        aria-hidden={open || undefined}
        tabIndex={open ? -1 : 0}
        onClick={() => {
          tabOpenRef.current = true
          onOpen()
        }}
        className="right-edge-sidecar__tab no-drag focus-ring"
        style={{ width: RIGHT_EDGE_TAB_WIDTH }}
      >
        <span className="right-edge-sidecar__rail" aria-hidden="true" />
      </button>
      {/* The drawer stays mounted while parked (hidden and out of the accessibility tree), so a reveal never
          re-mounts the answer and replays its entrance animation. */}
      <aside
        tabIndex={-1}
        role="complementary"
        aria-label="Métis"
        data-coach-hit
        aria-hidden={!open || undefined}
        className="right-edge-sidecar__drawer"
        style={{ maxWidth: RIGHT_EDGE_DRAWER_WIDTH }}
        onKeyDown={(event) => {
          // D11: Escape during an IME composition cancels the composition; the IME keeps it.
          const isComposing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
          if (dockEscapeHides({ key: event.key, isComposing }, canClose)) {
            event.preventDefault()
            event.stopPropagation()
            close()
          }
        }}
      >
        <div className="right-edge-sidecar__drawer-scroll">
          <header className="right-edge-sidecar__header">
            <span className="right-edge-sidecar__header-leading">
              {canClose ? (
                <button
                  type="button"
                  aria-label="Hide Métis"
                  title="Hide"
                  onClick={close}
                  className="right-edge-sidecar__header-back no-drag focus-ring"
                >
                  <ChevronRight size={18} strokeWidth={1.9} aria-hidden="true" />
                </button>
              ) : null}
              <span className="right-edge-sidecar__identity">
                <span>Métis</span>
              </span>
            </span>
            <span className="right-edge-sidecar__header-leading">
              <span className="right-edge-sidecar__status" data-right-edge-status={status} aria-live="polite">
                <span className="right-edge-sidecar__status-dot" aria-hidden="true" />
                <span>{status}</span>
              </span>
            </span>
          </header>

          {liveNotice ? (
            <p className="right-edge-sidecar__status-notice" role="status" aria-label={liveNotice} title={liveNotice}>
              {compactLiveNotice(liveNotice)}
            </p>
          ) : null}

          {listening && onToggleListen ? (
            <div className="right-edge-sidecar__meeting" role="group" aria-label="Meeting controls">
              <span className="right-edge-sidecar__meeting-label">{paused ? 'Meeting paused' : 'Meeting live'}</span>
              {typeof startedAt === 'number' && startedAt > 0 ? (
                <span className="right-edge-sidecar__meeting-time" aria-label="Meeting duration">
                  <ElapsedClock startedAt={startedAt} paused={paused} pausedMs={pausedMs} pausedAt={pausedAt} />
                </span>
              ) : null}
              {onOpenReader ? (
                <DockAction label={readerStrings.openTranscriptName} onClick={() => onOpenReader('transcript')}>
                  <ScrollText size={16} strokeWidth={1.9} />
                </DockAction>
              ) : null}
              {onTogglePause ? (
                <DockAction label={paused ? 'Resume meeting' : 'Pause meeting'} onClick={onTogglePause}>
                  {paused ? <Play size={16} strokeWidth={1.9} /> : <Pause size={16} strokeWidth={1.9} />}
                </DockAction>
              ) : null}
              <DockAction label="Stop meeting" onClick={onToggleListen} active>
                <Square size={16} strokeWidth={1.9} />
              </DockAction>
            </div>
          ) : null}

          {body !== undefined && body !== null ? (
            <section aria-label="Métis response" aria-live="polite" className="right-edge-sidecar__body" tabIndex={0}>
              <div className="right-edge-sidecar__answer">{body}</div>
            </section>
          ) : meetingCue || coach ? null : (
            <section aria-label="Métis ready" aria-live="polite" className="right-edge-sidecar__body">
              <div className="right-edge-sidecar__empty">
                <span className="right-edge-sidecar__empty-mark">
                  <MantuMark size={22} round />
                </span>
                <p>{busy ? 'Working on it…' : 'The coach is here'}</p>
                <span>{busy ? 'The note will appear here.' : 'Live coaching stays on this side.'}</span>
              </div>
            </section>
          )}

          {onToggleListen || onTranscript ? (
            <div className="right-edge-sidecar__actions" aria-label="Métis actions">
              <div className="right-edge-sidecar__action-rail" data-right-edge-action-rail="true">
                {!listening && onToggleListen ? (
                  <span className="right-edge-sidecar__action-divider" aria-hidden="true" />
                ) : null}
                {!listening && onToggleListen ? (
                  <DockAction label="Start listening" onClick={onToggleListen} meetingStart>
                    <AudioLines size={17} strokeWidth={1.9} />
                  </DockAction>
                ) : null}
                {listening && onTranscript ? (
                  <button
                    type="button"
                    aria-label={transcriptShown ? 'Hide transcript' : 'Show transcript'}
                    aria-pressed={transcriptShown}
                    className="right-edge-sidecar__history no-drag focus-ring"
                    onClick={onTranscript}
                  >
                    Transcript
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          <WalkthroughCoachHost />
          <TaskCardsHost />
          {commandState.proposalId && !commandState.preview ? (
            <section
              className="right-edge-sidecar__pending"
              aria-label="Pending command without a verified preview"
              role="status"
            >
              <p>A pending external action has no verified summary. It cannot be approved here.</p>
              <button
                type="button"
                aria-label="Cancel pending action"
                disabled={pendingCancelStatus === 'cancelling'}
                onClick={cancelPendingCommand}
                className="right-edge-sidecar__pending-cancel no-drag focus-ring"
              >
                {pendingCancelStatus === 'cancelling' ? 'Cancelling…' : 'Cancel pending action'}
              </button>
              {pendingCancelStatus === 'cancelled' ? <p>The pending action was cancelled.</p> : null}
              {pendingCancelStatus === 'unavailable' ? <p>That pending action is no longer available.</p> : null}
            </section>
          ) : null}
          {onOpenReader && detailsAvailable ? (
            <button
              type="button"
              aria-label={readerStrings.openDetailsName}
              className="right-edge-sidecar__history no-drag focus-ring"
              data-re-open-reader="details"
              onClick={() => onOpenReader('details')}
            >
              {readerStrings.openDetails}
            </button>
          ) : null}

          <section
            ref={coachRef}
            tabIndex={-1}
            className="right-edge-sidecar__coach"
            aria-label="Live coach"
            data-coach-state={
              liveNotice ? 'error' : busy ? 'loading' : coach || knowQuotesMeeting ? 'tips' : 'empty'
            }
          >
            <header className="coach-edge-head">
              <span className="coach-live-dot" data-coach-live />
              <span>{listening ? 'Live' : 'Ready'}</span>
            </header>
            <div className="coach-edge-contents">
              <article className="coach-tip" data-coach-now>
                {liveNotice ? <p role="alert">{liveNotice}</p> : null}
                {!liveNotice && busy ? <p>Preparing a tip.</p> : null}
                {!liveNotice && !busy && !coach && !knowQuotesMeeting ? (
                  <p>The coach is ready when the meeting starts.</p>
                ) : null}
                {coach}
              </article>
              {nextCard?.scenario === 'sales' ? (
                <div data-coach-next data-coach-scenario="sales">
                  {nextCard.cards.map(coachCard)}
                </div>
              ) : nextCard?.scenario === 'recruitment' ? (
                <div data-coach-next data-coach-scenario="recruitment">
                  {nextCard.cards.map(coachCard)}
                </div>
              ) : nextCard?.scenario === 'proposal' ? (
                <div data-coach-next data-coach-scenario="proposal">
                  {nextCard.cards.map(coachCard)}
                </div>
              ) : nextCard ? (
                <div data-coach-next data-coach-fallback="new-account">
                  {nextCard.cards.map(coachCard)}
                </div>
              ) : null}
            </div>
            <div data-coach-consent-stay data-coach-hit className="coach-consent-stay">
              <p className="coach-consent-line" data-re-privacy="consent">
                <span className="coach-live-dot" data-coach-live aria-hidden="true" />
                <ShieldCheck size={14} aria-hidden="true" />
                <span>Recording consent stays visible while coaching is on.</span>
              </p>
              <p className="coach-route-chip" data-route-model={modelLine}>
                {routeChip(modelLine)}
              </p>
              {fallbackNote ? (
                <p data-coach-fallback role="status">
                  {fallbackNote}
                </p>
              ) : null}
            </div>
            <footer className="coach-edge-foot">
              <button
                type="button"
                className="coach-icon-btn no-drag focus-ring"
                aria-label="Pin"
                onClick={onPin}
                disabled={!onPin}
              >
                <Pin size={14} aria-hidden="true" />
                <span>Pin</span>
              </button>
              <button
                type="button"
                className="coach-icon-btn no-drag focus-ring"
                data-coach-fold
                aria-label="Fold"
                onClick={onClose}
              >
                <PanelRightClose size={14} aria-hidden="true" />
                <span>Fold</span>
              </button>
            </footer>
          </section>
        </div>
      </aside>
    </div>
  )
}
