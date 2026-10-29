import { memo, useState } from 'react'
import {
  Copy,
  Check,
  RefreshCw,
  FileDown,
  ShieldCheck,
  ChevronsDown,
  ThumbsUp,
  ThumbsDown,
  Eye,
  EyeOff,
  X
} from 'lucide-react'
import { PROVIDERS, type ProviderId } from '@shared/providers'
import { isScreenCapturePermissionError, needsAppRelaunchForScreenCapture } from '@shared/screen-capture'
import { Markdown } from './Markdown'
import { TextButton } from './ui'
import { AgentStatus } from './AgentStatus'
import { ArtifactChips, saveNoteForTurn } from './ArtifactChips'
import { LinkFailureNotice } from './LinkFailureNotice'
import { copyText } from '../lib/copy-text'
import { useFlash } from '../lib/useFlash'
import { OtherModeNote } from './OtherModeNote'
import { accelLabel } from '../lib/keys'
import { isOnboardingDemoActive } from '../lib/onboarding-demo-guard'

/** A fact-check verdict: parse a leading "VERDICT: <X>" line; the rest is the bulleted reasoning. */
const VERDICTS: Record<string, { label: string; chip: string }> = {
  TRUE: {
    label: 'True',
    chip: 'bg-[var(--color-success)]/15 text-[var(--color-success)] border-[var(--color-success)]/30'
  },
  FALSE: {
    label: 'False',
    chip: 'bg-[var(--color-danger)]/15 text-[var(--color-danger)] border-[var(--color-danger)]/30'
  },
  MISLEADING: {
    label: 'Misleading',
    chip: 'bg-[var(--color-danger)]/10 text-[color:var(--color-danger)] border-[var(--color-danger)]/25'
  },
  UNVERIFIABLE: {
    label: 'Unverifiable',
    chip: 'bg-white/[0.06] text-[color:var(--color-ink-2)] border-[var(--color-hair-soft)]'
  }
}
function parseVerdict(text: string): { key: string; rest: string } | null {
  const m = text.match(/VERDICT:\s*(TRUE|FALSE|MISLEADING|UNVERIFIABLE)\b/i)
  if (!m) return null
  return { key: m[1].toUpperCase(), rest: text.slice((m.index ?? 0) + m[0].length).replace(/^[\s:.-]*/, '') }
}

/** Turn a raw provider error into one actionable line of recovery coaching (section B failure states). */
function errorHint(error: string): string | null {
  const e = error.toLowerCase()
  // No hint for main's Dust reconnect message (index.ts: "Open Settings and reconnect Dust once"): the
  // remedy is already complete, and the key hint below would send the user to re-enter an OAuth token the
  // Dust CLI minted — one they never typed and cannot re-paste.
  if (/dust session expired/.test(e)) return null
  if (/rate.?limit|\b429\b|too many request/.test(e))
    return 'The provider is rate-limiting you. Wait a moment, or switch providers in Settings.'
  // `expired` must carry key/api/token context: on its own it also matches a session/OAuth expiry, whose
  // fix is a reconnect, not a key edit.
  if (/invalid.*(key|api)|incorrect api key|unauthor|\b401\b|(api|key|token).*expired|expired.*(api|key|token)/.test(e))
    return 'Your API key may be invalid or expired. Update it in Settings → AI.'
  if (/timed out|timeout|no response/.test(e))
    return 'The model took too long. Retry, or pick a faster tier in Settings → Thinking mode.'
  if (/network|fetch failed|enotfound|econnrefused|getaddrinfo|offline|dns/.test(e))
    return 'Looks like a network problem. Check your connection, then retry.'
  if (/quota|insufficient|billing|credit|payment/.test(e))
    return 'The provider reports a quota or billing issue. Check your account, or switch providers in Settings.'
  // No hint for the vision/screenshot case: the raw error ("… can't read screenshots. Switch to Claude
  // or GPT in Settings, or ask without a screen capture.") is already complete — a hint duplicates it.
  return null
}

export const Answer = memo(function Answer({
  text,
  streaming,
  error,
  captureNotice,
  onDismissNotice,
  prompt,
  label,
  kind,
  usedScreen,
  modeId,
  provider,
  onRetry,
  onGoDeeper,
  captureAccel,
  askId,
  variant = 'default'
}: {
  text: string
  streaming: boolean
  error: string | null
  /** Non-terminal notice that screen capture failed. Private View and transient capture failures may
   *  still have a text/context answer below; a denied screen permission still lets a typed question be
   *  answered as text (with this notice shown). Always dismissible via onDismissNotice. */
  captureNotice?: string | null
  /** Clears the capture notice so the user can dismiss it and keep using chat without Screen Recording. */
  onDismissNotice?: () => void
  prompt?: string
  label?: string
  kind?: 'answer' | 'factcheck'
  /** True when this answer was grounded in a screenshot — drives the "Viewed screen" trust chip
   *  independent of the displayed label/question (see state.ts AnswerState.usedScreen). */
  usedScreen?: boolean
  /** The mode this answer was asked in (AnswerState.modeId); a note shows when the mode has changed since. */
  modeId?: string
  /** Who is answering (from streamMeta) — names the brain in the waiting state instead of an anonymous
   *  spinner ("Asking your Dust agent…"). */
  provider?: ProviderId
  onRetry?: () => void
  onGoDeeper?: () => void
  /** The LIVE, resolved screen-capture accelerator (settings.shortcuts.capture, or the shipped default),
   *  passed down from App so this empty-state hint never shows a stale/hardcoded binding once the user
   *  rebinds or clears it in Settings → Shortcuts. Falls back to the shipped default when omitted (demo
   *  seeding / callers that don't thread it through). */
  captureAccel?: string
  /** This answer's real id (App.tsx's ask.answer.id) — threaded into the rating so Operator attaches it
   *  to the exact answer, not whatever this process last happened to send. */
  askId?: string
  /** The right-edge dock has a fixed narrow reading surface; its footer must wrap inside that surface. */
  variant?: 'default' | 'sidecar'
}): JSX.Element {
  const [copied, flashCopied] = useFlash(1500)
  const [copyError, setCopyError] = useState<string | null>(null)
  const [saved, flashSaved] = useFlash(1800)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [rated, setRated] = useState<'up' | 'down' | null>(null)
  const [artifactRefresh, setArtifactRefresh] = useState(0)

  // First-token wait. The orb is the liveness signal — no elapsed-time coaching.
  const thinking = !text && streaming
  const containerClass = [
    'answer flex flex-col gap-2',
    variant === 'sidecar' ? 'answer--sidecar' : 'fade-up mx-auto max-w-[620px]'
  ].join(' ')

  // Record the user's verdict on this answer. Metadata only (rating + kind) → audit log; no content sent.
  // MQA-278: refuses while the Act 2 onboarding demo is on screen — nothing real should be written
  // while a scripted, non-real screen is up, whether or not this particular answer's text is tagged.
  const rate = (r: 'up' | 'down'): void => {
    if (isOnboardingDemoActive()) return
    setRated(r)
    void window.toto.answerFeedback({ rating: r, kind: kind ?? 'answer', askId })
  }

  const saveNote = (): void => {
    // MQA-278 — same demo-screen refusal as rate() above; see lib/onboarding-demo-guard.ts.
    if (!text || isOnboardingDemoActive()) return
    // Save the user-facing label (the claim/question), NEVER the engineered prompt scaffold + guard line.
    const noteTitle = label || prompt || ''
    saveNoteForTurn(window.toto, { askId, title: noteTitle, answer: text })
      .then(({ refetch }) => {
        flashSaved()
        setSaveError(null)
        if (refetch) setArtifactRefresh((n) => n + 1)
      })
      .catch((e) => setSaveError(`Save failed: ${e instanceof Error ? e.message : String(e)}`))
  }
  // Show the user-facing label (the claim/question) — NEVER the engineered `prompt` scaffold. For plain
  // asks the typed question IS the prompt, so it falls back to that; engineered callers pass a clean label.
  const display = label ?? prompt
  // "Viewed screen" trust signal: the answer was grounded in a screenshot (state.ts AnswerState.usedScreen,
  // set from req.mode === 'vision' — independent of what's displayed, so a real typed question can show as
  // the header AND still carry this badge). When there's nothing else to show (a blank-Enter screen-ask),
  // the badge stands alone as its own header row; otherwise it's a small eyebrow above the real question.
  const screenContext = !!usedScreen && !display
  const headerBase = screenContext ? (
    <div className="flex w-fit items-center gap-1.5 rounded-full border border-[var(--color-accent)]/30 bg-[var(--color-accent-soft)] px-2.5 py-1 text-[11px] font-semibold text-[color:var(--color-ink-2)]">
      <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-accent-2)] shadow-[0_0_6px_var(--color-accent-2)]" />
      <Eye size={12} /> Viewed screen
    </div>
  ) : display ? (
    <div className="rounded-lg border border-[var(--color-hair-soft)] bg-white/[0.03] px-3 py-2 text-[13px] font-medium text-[color:var(--color-ink)] break-words">
      {kind === 'factcheck' && (
        <>
          <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-[color:var(--color-ink-3)]">
            <ShieldCheck size={11} /> Fact-check
          </div>
          {/* Persistent caveat: the app has no web search, so a verdict is the model's parametric
              knowledge, not a verified lookup — this must not read as "checked against the web". */}
          <div className="mb-1 text-[10px] font-normal normal-case tracking-normal text-[color:var(--color-ink-3)]">
            AI-inferred from the model&apos;s knowledge, not a web lookup. Verify anything important.
          </div>
        </>
      )}
      {usedScreen && (
        <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-[color:var(--color-ink-3)]">
          <Eye size={11} /> Viewed screen
        </div>
      )}
      {display}
    </div>
  ) : null
  const header = (
    <>
      <OtherModeNote modeId={modeId} />
      {headerBase}
    </>
  )

  // Capture-failure banner. It is amber because it reports a recoverable access/capture condition rather
  // than a model failure. Permission-denied visual asks intentionally stop here until the user retries.
  const notice = captureNotice ? (
    <div
      role="status"
      className="relative flex flex-col items-start gap-1.5 rounded-lg border border-[var(--color-warn)]/30 bg-[var(--color-warn)]/10 px-3 py-2 pr-8 text-[12px] leading-snug text-[color:var(--color-ink-2)] break-words [overflow-wrap:anywhere]"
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
      {onDismissNotice && (
        // Dismiss so a declined Screen Recording grant never wedges the UI — the user can close this and
        // keep asking text questions (chat works without screen access).
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onDismissNotice}
          className="no-drag focus-ring absolute right-1.5 top-1.5 rounded-md p-1 text-[color:var(--color-ink-3)] hover:bg-white/10 hover:text-[color:var(--color-ink)]"
        >
          <X size={12} />
        </button>
      )}
    </div>
  ) : null

  // Who is answering (streamMeta). Deliberately computed OUTSIDE the `thinking` branch: state.ts keeps the
  // previous answer on screen until the new request's first chunk lands, so from the second ask of a session
  // onward `thinking` is false and an attribution rendered only there is never seen again — precisely when a
  // silent failover has re-routed the ask to a provider other than the one Settings still shows as active.
  const who = provider === 'dust' ? 'your Dust agent' : provider ? PROVIDERS[provider]?.label : undefined
  // Byline on the answer itself: names the brain that actually produced this text, so a failover away from
  // the configured provider is visible instead of silent, and a request streaming under a stale previous
  // answer still says who is working on it.
  const attribution = who ? (
    <div className="flex items-center gap-1.5 text-[11px] text-[color:var(--color-ink-3)]">
      {streaming ? (
        <AgentStatus kind="working" size="inline" caption />
      ) : (
        <>
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-accent)]" />
          Answered by {who}
        </>
      )}
    </div>
  ) : null

  const copy = (): void => {
    if (!text) return
    void copyText(text, navigator.clipboard).then((failure) => {
      if (failure) {
        setCopyError(failure)
        return
      }
      flashCopied()
      setCopyError(null)
    })
  }

  const footer =
    !streaming && (text || error) ? (
      <div className="answer__footer mt-1 flex flex-col gap-1.5">
        <div className="answer__footer-row flex items-center gap-1.5">
          <TextButton onClick={copy} disabled={!text}>
            {copied ? <Check size={11} className="text-[var(--color-success)]" /> : <Copy size={11} />}
            {copied ? 'Copied' : 'Copy'}
          </TextButton>
          {text && (
            <TextButton onClick={saveNote} title="Save this answer as a markdown note">
              {saved ? <Check size={11} className="text-[var(--color-success)]" /> : <FileDown size={11} />}
              {saved ? 'Saved' : 'Save note'}
            </TextButton>
          )}
          {onRetry && (
            <TextButton icon={RefreshCw} onClick={onRetry}>
              Retry
            </TextButton>
          )}
          {text && onGoDeeper && kind !== 'factcheck' && (
            <TextButton icon={ChevronsDown} onClick={onGoDeeper} title="Re-answer with more depth and detail">
              Go deeper
            </TextButton>
          )}
          {text && (
            <div className="ml-auto flex items-center gap-0.5" title="Was this useful?">
              <button
                type="button"
                aria-label="Good answer"
                onClick={() => rate('up')}
                className={[
                  'no-drag focus-ring flex items-center rounded-md p-1 transition-colors',
                  rated === 'up'
                    ? 'text-[color:var(--color-success)]'
                    : 'text-[color:var(--color-ink-3)] hover:bg-white/10 hover:text-[color:var(--color-ink)]'
                ].join(' ')}
              >
                <ThumbsUp size={11} />
              </button>
              <button
                type="button"
                aria-label="Bad answer"
                onClick={() => rate('down')}
                className={[
                  'no-drag focus-ring flex items-center rounded-md p-1 transition-colors',
                  rated === 'down'
                    ? 'text-[color:var(--color-danger)]'
                    : 'text-[color:var(--color-ink-3)] hover:bg-white/10 hover:text-[color:var(--color-ink)]'
                ].join(' ')}
              >
                <ThumbsDown size={11} />
              </button>
            </div>
          )}
        </div>
        <ArtifactChips turnId={askId} settled={!streaming} refreshKey={artifactRefresh} />
        <LinkFailureNotice />
        {saveError && (
          <div
            role="alert"
            className="rounded-lg border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-2 py-1 text-[11px] text-[var(--color-danger)]"
          >
            {saveError}
          </div>
        )}
        {copyError && (
          <div
            role="alert"
            className="rounded-lg border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-2 py-1 text-[11px] text-[var(--color-danger)]"
          >
            {copyError}
          </div>
        )}
      </div>
    ) : null

  if (error) {
    const hint = errorHint(error)
    return (
      <div className={containerClass}>
        {header}
        {notice}
        {/* state.ts preserves any partial answer captured before the error — show it (same markdown
            rendering as the normal path) so the user isn't left staring at a red box that hides real,
            already-streamed content the footer's Copy button can still copy. */}
        {text && (
          <div aria-live="polite" aria-atomic="false">
            <Markdown>{text}</Markdown>
          </div>
        )}
        <div
          role="alert"
          className="rounded-lg border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-3 py-2.5 text-[13px] text-[var(--color-danger)] break-words [overflow-wrap:anywhere]"
        >
          {error}
          {hint && (
            <div className="mt-1.5 text-[12px] leading-snug text-[color:var(--color-ink-2)] break-words [overflow-wrap:anywhere]">
              {hint}
            </div>
          )}
        </div>
        {footer}
      </div>
    )
  }
  if (thinking) {
    // MQA-269: no provider name here. The wait re-renders on every failover attempt; naming the brain
    // narrated each hop. The finished answer's `Answered by` byline remains the one attribution surface.
    return (
      <div className={containerClass}>
        {header}
        {notice}
        <AgentStatus kind="thinking" size="hero" />
      </div>
    )
  }
  if (!text) {
    return (
      <div className={containerClass}>
        {header}
        {notice}
        <div className="rounded-lg border border-[var(--color-hair-soft)] bg-white/[0.03] px-3 py-6 text-center text-[13px] text-[color:var(--color-ink-2)]">
          {/* Capture can be UNBOUND ('' is the unbind sentinel — see the shortcuts schema in shared/ipc.ts),
              so never print a key hint with an empty key in it. Point at the bar's camera button instead,
              which is always there. Same truthfulness rule Bar.tsx:555 already applies to its tooltip. */}
          {captureAccel
            ? `Ask a question or press ${accelLabel(captureAccel)} to capture your screen.`
            : 'Ask a question, or use the camera button in the bar to capture your screen.'}
        </div>
      </div>
    )
  }
  const verdict = kind === 'factcheck' ? parseVerdict(text) : null
  return (
    <div className={containerClass}>
      {header}
      {notice}
      {attribution}
      <div className="develop-in" aria-live="polite" aria-atomic="false" aria-busy={streaming}>
        {verdict ? (
          <div className="flex flex-col gap-2">
            <span
              className={`inline-flex w-fit items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-semibold ${VERDICTS[verdict.key].chip}`}
            >
              {VERDICTS[verdict.key].label}
            </span>
            <Markdown>{verdict.rest}</Markdown>
          </div>
        ) : kind === 'factcheck' && streaming ? (
          // Hide the raw "VERDICT:" scaffold from view until the verdict word streams in and parses.
          <AgentStatus kind="working" size="inline" caption />
        ) : (
          <Markdown>{text}</Markdown>
        )}
        {streaming && (
          <span className="ml-0.5 inline-block h-[14px] w-[6px] translate-y-[2px] animate-pulse rounded-[1px] bg-[var(--color-accent)] align-middle" />
        )}
      </div>
      {footer}
    </div>
  )
})
