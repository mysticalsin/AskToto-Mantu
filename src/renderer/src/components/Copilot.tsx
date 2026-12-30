import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { PaceNotice } from './PaceNotice'
import { OtherModeNote } from './OtherModeNote'
import { Eye, EyeOff, AudioLines, AlertTriangle } from 'lucide-react'
import type { TranscriptLine } from '@shared/ipc'
import { canNameLiveVoice, transcriptDisplayName } from '@shared/speaker-names'
import { VoiceNamesLaterLine } from './VoiceNamesLaterLine'
import { SpeakerNameChoices, useStableSpeakerChoices } from './SpeakerNameChoices'
import { useMeetingAttendeeNames } from '../lib/use-meeting-attendees'
import { isScreenCapturePermissionError, needsAppRelaunchForScreenCapture } from '@shared/screen-capture'
import { isMeetingAudioNote } from '../lib/listen-preflight'
import { ListenRightsFix } from './ListenRightsFix'
import type { AnswerState } from '../state'
import { Markdown } from './Markdown'
import { AgentStatus } from './AgentStatus'
import { transcriptDisplayText } from '@shared/inverse-text-normalisation'
import { translationFor, useLiveTranslation, type TranslationEntry } from '../lib/live-translation'
import { CopilotCopyControl, resolveCopilotCopy, type CopilotCopyFeedback } from './CopilotCopyControl'
import { groupTranscriptParagraphs } from '../lib/transcript-paragraphs'
import { isScrolledToEnd } from '../lib/scroll-at-end'

// Cap on how many transcript lines render live in the copilot panel — see the comment above transcriptRows.
const TRANSCRIPT_RENDER_LIMIT = 150

/** One speaker-turn bubble: the paragraph's committed lines joined with a space, then the in-progress text
 *  dimmed inline. Display only; `lines` state and the saved transcript are untouched. Memoized with a custom
 *  comparator: committed lines are stable objects (see listen.ts's commitLine), so a paragraph re-renders only
 *  when one of its lines, its pending line or one of its translations is replaced by a new object. A line is
 *  replaced (never mutated) when a provisional placeholder commits or a Speaker Intelligence name attaches. */
const TranscriptParagraphRow = memo(
  function TranscriptParagraphRow({
    lines,
    pending,
    youLabel,
    translations,
    choiceLabels
  }: {
    lines: readonly TranscriptLine[]
    pending: TranscriptLine | null
    youLabel?: string | null
    /** G73: the translation of each committed line's exact revision, a separate channel that never rewrites `line.text`. */
    translations: readonly (TranslationEntry | null)[]
    choiceLabels?: readonly string[]
  }): JSX.Element {
    // The label comes from the first committed line that carries a name (a name attaches after the line
    // commits), else the first committed line; the pending line only labels a pending-only paragraph.
    const first = lines.find((l) => l.name) ?? lines[0] ?? pending
    const speaker = first?.speaker ?? 'them'
    const label = first ? transcriptDisplayName(first, { youLabel }) : ''
    const translated = translations.filter((entry): entry is TranslationEntry => entry !== null)
    return (
      <div className={speaker === 'you' ? 'flex justify-end' : 'flex justify-start'}>
        <div
          className={[
            'max-w-[82%] rounded-[var(--radius-xl)] px-3 py-1.5 text-[13px] leading-snug break-words',
            speaker === 'you'
              ? 'bg-[var(--color-accent-soft)] text-[color:var(--color-ink)]'
              : 'bg-white/[0.06] text-[color:var(--color-ink)]',
            // ASR quality (1B.2b): a paragraph with only a provisional line is a "…" placeholder or partial
            // for a window still decoding; fade the whole bubble so it reads as pending. Once a committed
            // line exists only the trailing pending text is dimmed (below).
            lines.length === 0 ? 'opacity-40' : ''
          ].join(' ')}
        >
          <span className="mr-1.5 text-[11px] font-semibold uppercase text-[color:var(--color-ink-3)]">
            {label}
            {first && canNameLiveVoice(first) && <SpeakerNameChoices labels={choiceLabels ?? []} current={label} />}
          </span>
          {/* One span per committed line, like the Reader. No live region wraps this list, so the dimmed partial
              stays readable to assistive tech; the Reader, which is a live region, hides its partial instead. */}
          {lines.map((line, i) => (
            <span key={line.t}>
              {i > 0 ? ' ' : ''}
              {transcriptDisplayText(line)}
            </span>
          ))}
          {pending && (
            <>
              {lines.length > 0 ? ' ' : ''}
              <span className="opacity-50">{transcriptDisplayText(pending)}</span>
            </>
          )}
          {translated.length > 0 && (
            <div className="mt-0.5 text-[12px] italic text-[color:var(--color-ink-3)]">
              <span className="sr-only">Translation: </span>
              {translated.map((entry) => entry.text).join(' ')}
              {translated.some((entry) => entry.lowConfidence) && (
                <>
                  <span className="sr-only">, </span>
                  <span className="ml-1.5 not-italic">Low confidence</span>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    )
  },
  (prev, next) =>
    prev.youLabel === next.youLabel &&
    prev.choiceLabels === next.choiceLabels &&
    prev.pending === next.pending &&
    prev.lines.length === next.lines.length &&
    prev.lines.every((line, i) => line === next.lines[i]) &&
    prev.translations.length === next.translations.length &&
    prev.translations.every((entry, i) => entry === next.translations[i])
)

export const Copilot = memo(function Copilot({
  lines,
  suggestion,
  listening,
  loading,
  loadingPct,
  error,
  captureNotice,
  autosaveWarning,
  showTranscript,
  youLabel,
  onSystemAudioReady,
  onEnd: _onEnd
}: {
  lines: TranscriptLine[]
  suggestion: AnswerState | null
  mode: string
  listening: boolean
  loading: boolean
  loadingPct: number | null
  error: string | null
  /** Mic-side label from profile.name when set; honest "You" fallback when empty. */
  youLabel?: string | null
  /** Non-terminal notice that screen capture failed (Private View on, permission revoked) while the
   *  suggestion STILL streams from the transcript — shown as an amber strip above the card, not in place
   *  of the answer (mirrors Answer.tsx's captureNotice). */
  captureNotice?: string | null
  /** True after repeated autosave failures during a live meeting — a data-loss warning so the user can
   *  free disk / fix permissions before the meeting ends and the recap save also fails. */
  autosaveWarning?: boolean
  showTranscript: boolean
  /** Meeting audio turned Ready from the banner's own fix: re-attach system audio without a manual restart. */
  onSystemAudioReady?: () => void
  onEnd: () => void
}): JSX.Element {
  const scroller = useRef<HTMLDivElement>(null)
  const [copyFeedback, setCopyFeedback] = useState<CopilotCopyFeedback>('idle')
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const translations = useLiveTranslation()

  // Rendering the WHOLE array on every parent render would re-diff the entire history instead of just the
  // newest paragraph. Rows are therefore memoized paragraphs keyed by their first committed line's `t`
  // (a committed `t` is unique and never changes; see groupTranscriptParagraphs), or by speaker for a
  // pending-only paragraph. When the pipeline trims the front of `lines` at its cap, only the top
  // same-speaker run can re-chunk, so at most that one row changes key; every later row keeps its key.
  //
  // A long call can accumulate thousands of lines — rendering/diffing all of them live is dead weight
  // once the panel can only ever show a scrollable tail of it. Cap the LIVE render to the most recent
  // TRANSCRIPT_RENDER_LIMIT lines; the full transcript is still saved and viewable in the Review screen.
  const truncated = lines.length > TRANSCRIPT_RENDER_LIMIT
  const meetingAttendees = useMeetingAttendeeNames(listening)
  const choiceLabels = useStableSpeakerChoices(lines, meetingAttendees)
  const transcriptRows = useMemo(() => {
    const visible = lines.slice(-TRANSCRIPT_RENDER_LIMIT)
    // Each row is a memoized TranscriptParagraphRow keyed by its first committed line's `t` (or by voice for a
    // pending-only paragraph), see groupTranscriptParagraphs. Array positions are not used: `lines` is trimmed
    // at the front, so an index would shift every key and remount every row on each new line.
    return groupTranscriptParagraphs(visible).map((paragraph) => (
      <TranscriptParagraphRow
        key={paragraph.key}
        lines={paragraph.lines}
        pending={paragraph.pending}
        youLabel={youLabel}
        choiceLabels={choiceLabels}
        translations={paragraph.lines.map((l) => translationFor(translations, l))}
      />
    ))
  }, [lines, translations, choiceLabels, youLabel])

  // Transcript is hidden during the call; the bar's "Transcript" button drives showTranscript on demand.
  const showTx = showTranscript

  // Follow the live edge only while the reader sits at the end: scrolling up to read stops the follow, and
  // scrolling back to the bottom resumes it. `onScroll` on the scroller keeps this flag current.
  const followRef = useRef(true)
  useEffect(() => {
    const el = scroller.current
    if (el && followRef.current) el.scrollTop = el.scrollHeight
  }, [lines, translations])

  // The scroller section only mounts while showTx is true, so opening it mid-call (no new line arriving)
  // must jump to the latest line and follow from there.
  useEffect(() => {
    if (!showTx) return
    followRef.current = true
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }, [showTx])

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current)
    }
  }, [])

  // Real flag (state.ts AnswerState.usedScreen), not a label string-match — robust even if a future
  // caller passes a different label alongside a screenshot-grounded answer.
  const isViewedScreen = !!suggestion?.usedScreen
  // Card wears accent fill/border only when there is actual content to show
  const cardHasContent = Boolean(suggestion?.text || suggestion?.streaming)

  const copySuggestion = (): void => {
    void resolveCopilotCopy(suggestion?.text, navigator.clipboard).then((result) => {
      setCopyFeedback(result.feedback)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = null
      if (result.ms <= 0) return
      copyTimer.current = setTimeout(() => {
        copyTimer.current = null
        setCopyFeedback('idle')
      }, result.ms)
    })
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Capture-failure strip. Transcript-only suggestions remain available for transient failures, but
          a screen-permission denial stops the visual request until the user grants access and retries. */}
      {captureNotice && (
        <div
          role="status"
          className="flex flex-col items-start gap-1.5 rounded-lg border border-[var(--color-warn)]/30 bg-[var(--color-warn)]/10 px-3 py-2 text-[12px] leading-snug text-[color:var(--color-ink-2)] break-words [overflow-wrap:anywhere]"
        >
          <div className="flex items-start gap-1.5">
            <EyeOff size={13} className="mt-0.5 shrink-0 text-[color:var(--color-warn)]" />
            <span>{captureNotice}</span>
          </div>
          {isScreenCapturePermissionError(captureNotice) &&
            (needsAppRelaunchForScreenCapture(captureNotice) ? (
              <button
                type="button"
                onClick={() => void window.toto.relaunch()}
                className="no-drag focus-ring rounded-full bg-[var(--color-warn)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--color-ink)] hover:bg-[var(--color-warn)]/25"
              >
                Restart Métis
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void window.toto.openPermissionSettings('screenRecording')}
                className="no-drag focus-ring rounded-full bg-[var(--color-warn)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--color-ink)] hover:bg-[var(--color-warn)]/25"
              >
                Open Screen Recording settings
              </button>
            ))}
        </div>
      )}
      {/* Autosave data-loss warning — stronger (danger) treatment than the capture notice; the meeting is
          still recording but recent minutes may not be persisting. */}
      {autosaveWarning && (
        <div
          role="alert"
          className="flex items-start gap-1.5 rounded-lg border border-[var(--color-danger)]/40 bg-[var(--color-danger)]/10 px-3 py-2 text-[12px] leading-snug text-[color:var(--color-danger)] break-words [overflow-wrap:anywhere]"
        >
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          <span>
            Autosave is failing. Recent minutes may not be saved. Check free disk space and folder permissions.
          </span>
        </div>
      )}
      {/* Suggestion card — neutral at rest; accent fill/border only when content is present */}
      <section
        aria-live="polite"
        aria-atomic="false"
        className={[
          'rounded-[var(--radius-lg)] border px-3.5 py-3',
          cardHasContent
            ? 'border-[var(--color-accent)]/30 bg-[var(--color-accent-soft)]'
            : 'border-[var(--color-hair)] bg-white/[0.03]'
        ].join(' ')}
      >
        <OtherModeNote modeId={suggestion?.modeId} />
        {/* No generic "Copilot" eyebrow — the card speaks for itself. Show only the meaningful "Viewed
            screen" context chip (so the user knows an answer was grounded in a screenshot), a subtle
            "still working" cue when a NEW action is loading while the PREVIOUS answer stays on screen
            (it never gets blanked between clicks — see state.ts's run()), and the copy button. */}
        {(isViewedScreen || suggestion?.text) && (
          <div className={['mb-1.5 flex items-center', isViewedScreen ? 'justify-between' : 'justify-end'].join(' ')}>
            {isViewedScreen && (
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[color:var(--color-ink)]">
                <Eye size={12} />
                Viewed screen
              </div>
            )}
            <div className="flex items-center gap-1.5">
              {suggestion?.text && suggestion?.streaming && (
                <AgentStatus kind="working" size="inline" caption="Answering" />
              )}
              {suggestion?.text && <CopilotCopyControl feedback={copyFeedback} onClick={copySuggestion} />}
            </div>
          </div>
        )}
        {suggestion?.error ? (
          <div className="text-[13px] text-[var(--color-danger)] break-words">{suggestion.error}</div>
        ) : suggestion?.text ? (
          <Markdown streaming={suggestion.streaming}>{suggestion.text}</Markdown>
        ) : suggestion?.streaming ? (
          <AgentStatus kind="thinking" size="hero" />
        ) : (
          <div className="text-center text-[13px] leading-snug text-[color:var(--color-ink-2)]">
            {listening ? (
              'Pick an action below, or type a question.'
            ) : (
              <>
                Press the <AudioLines size={12} aria-hidden="true" className="inline-block align-middle" />
                <span className="sr-only">Start listening button</span> in the toolbar to start listening to your call.
              </>
            )}
          </div>
        )}
      </section>

      {/* Sticky listen error (silence/mic-lost/offline/reconnecting), the model-loading row, and the
          transcript are independent siblings, NOT a mutually-exclusive chain — a sticky error or a
          loading tick must not hide an already-open transcript (matches the captureNotice/autosaveWarning
          siblings above). Markup for each block is unchanged; only the conditions were decoupled. */}
      {error && (
        <div className="flex flex-col gap-1.5 text-[13px] text-[var(--color-danger)] break-words">
          <span>{error}</span>
          {/* Meeting audio missing (or Screen Recording refused): ONE action, the same flow as onboarding. */}
          {isMeetingAudioNote(error) && <ListenRightsFix onReady={onSystemAudioReady} />}
          {!isMeetingAudioNote(error) && /start the microphone|microphone|mic access/i.test(error) && (
            <button
              type="button"
              onClick={() => void window.toto.openPermissionSettings('microphone')}
              className="no-drag focus-ring w-fit rounded-full bg-[var(--color-danger)]/15 px-2.5 py-1 text-[11px] font-semibold text-[var(--color-danger)] hover:bg-[var(--color-danger)]/25"
            >
              Open Microphone settings
            </button>
          )}
        </div>
      )}
      {listening && <PaceNotice />}
      {loading && (
        <AgentStatus
          kind="loading-model"
          size="inline"
          caption="Getting speech ready, your words are kept"
          percent={loadingPct}
        />
      )}
      {/* Transcript — hidden during the call; shown only when the user opens it (bar → Transcript). */}
      {showTx && (
        <section>
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-ink-3)]">
            <span>Transcript</span>
            {meetingAttendees.length > 0 && (
              <span
                data-outlook-attendees=""
                className="max-w-[75%] truncate rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] font-medium normal-case tracking-normal text-[color:var(--color-ink-2)]"
                title={`Outlook invite: ${meetingAttendees.join(', ')}`}
              >
                In invite: {meetingAttendees.join(', ')}
              </span>
            )}
          </div>
          <VoiceNamesLaterLine />
          {truncated && (
            <div className="mb-1.5 text-[11px] text-[color:var(--color-ink-3)]">
              Earlier lines are in the Review transcript
            </div>
          )}
          <div
            ref={scroller}
            onScroll={(e) => {
              followRef.current = isScrolledToEnd(e.currentTarget)
            }}
            className="scroll-thin flex max-h-[240px] flex-col gap-1.5 overflow-y-auto pr-1"
          >
            {lines.length === 0 ? (
              <div className="py-2 text-[13px] text-[color:var(--color-ink-2)]">
                {listening ? 'Waiting for speech…' : 'No audio yet.'}
              </div>
            ) : (
              transcriptRows
            )}
          </div>
        </section>
      )}
    </div>
  )
})
