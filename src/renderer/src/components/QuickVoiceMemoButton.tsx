import { useEffect, useRef, useState } from 'react'
import { AlertCircle, Check, Loader2, Square, Voicemail } from 'lucide-react'

export interface QuickVoiceMemoButtonProps {
  /** External recording state when controlled by parent. */
  recording?: boolean
  /** Called when the user starts recording a quick voice memo. */
  onStartRecording?: () => void | Promise<void>
  /** Called when the user stops recording and saves into Recall/Brain. Returns true only when saved. */
  onStopAndSave?: (durationSec: number) => boolean | Promise<boolean>
  /** Optional error hint surfaced when capture or save fails. */
  errorMessage?: string | null
  /** What happened to the microphone, or to a memo that ended on its own or was saved incomplete. */
  notice?: string | null
  disabled?: boolean
  /** The recording has stopped and the memo is still being written. */
  transcribing?: boolean
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}

/**
 * Clean 1-click Ask Bar icon button for capturing a Quick Voice Memo directly
 * into Recall/Brain without requiring a focused text field.
 */
export function QuickVoiceMemoButton({
  recording: controlledRecording,
  onStartRecording,
  onStopAndSave,
  errorMessage = null,
  notice = null,
  disabled = false,
  transcribing = false
}: QuickVoiceMemoButtonProps): JSX.Element {
  const [internalRecording, setInternalRecording] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [justSaved, setJustSaved] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const isRecording = controlledRecording ?? internalRecording

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        clearTimeout(feedbackTimerRef.current)
        feedbackTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (!isRecording) {
      setElapsedSec(0)
      return
    }
    const id = setInterval(() => setElapsedSec((s) => s + 1), 1000)
    return () => clearInterval(id)
  }, [isRecording])

  const scheduleFeedbackReset = (ms: number): void => {
    if (feedbackTimerRef.current !== null) clearTimeout(feedbackTimerRef.current)
    feedbackTimerRef.current = setTimeout(() => {
      feedbackTimerRef.current = null
      setJustSaved(false)
      setSaveFailed(false)
    }, ms)
  }

  const handleClick = async (): Promise<void> => {
    if (disabled) return
    if (!isRecording) {
      setJustSaved(false)
      setSaveFailed(false)
      if (controlledRecording === undefined) setInternalRecording(true)
      await onStartRecording?.()
      return
    }
    const duration = elapsedSec
    if (controlledRecording === undefined) setInternalRecording(false)
    let saved = false
    try {
      saved = onStopAndSave ? (await onStopAndSave(duration)) === true : true
    } catch {
      saved = false
    }
    if (saved) {
      setSaveFailed(false)
      setJustSaved(true)
      scheduleFeedbackReset(1800)
    } else {
      setJustSaved(false)
      setSaveFailed(true)
      scheduleFeedbackReset(2500)
    }
  }

  const working = transcribing && !isRecording
  const showNotice = !isRecording && !working && Boolean(notice)
  const showError = !isRecording && !working && !justSaved && !showNotice && (saveFailed || Boolean(errorMessage))
  const errorLabel = errorMessage || 'No speech heard'
  const label = isRecording
    ? `Stop voice memo (${formatDuration(elapsedSec)})`
    : working
      ? 'Transcribing…'
      : showNotice
        ? (notice as string)
        : justSaved
          ? 'Voice memo saved'
          : showError
            ? errorLabel
            : 'Quick voice memo'

  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={isRecording}
      disabled={disabled}
      data-quick-voice-memo
      data-quick-voice-memo-state={
        isRecording
          ? 'recording'
          : working
            ? 'transcribing'
            : justSaved || showNotice
              ? 'saved'
              : showError
                ? 'error'
                : 'idle'
      }
      onClick={() => void handleClick()}
      className={[
        'no-drag focus-ring inline-flex items-center gap-1.5 rounded-[10px] px-1.5 py-1',
        'transition-colors duration-[var(--duration-hover)] disabled:opacity-50',
        isRecording || showError
          ? 'bg-[var(--color-danger-soft)] text-[color:var(--color-danger)]'
          : justSaved || showNotice
            ? 'bg-[var(--color-success-soft)] text-[color:var(--color-success)]'
            : 'text-[color:var(--color-ink-3)] hover:text-[color:var(--color-ink)]'
      ].join(' ')}
    >
      {isRecording ? (
        <>
          <span aria-hidden="true" className="size-2 animate-pulse rounded-full bg-[var(--color-danger)]" />
          <Square size={12} fill="currentColor" aria-hidden="true" />
          <span className="text-[11px] font-semibold tabular-nums">{formatDuration(elapsedSec)}</span>
          {notice ? (
            <span role="status" className="text-[11px] font-medium">
              {notice}
            </span>
          ) : null}
        </>
      ) : working ? (
        <>
          <Loader2 size={13} aria-hidden="true" className="animate-spin" />
          <span role="status" className="text-[11px] font-medium">
            {label}
          </span>
        </>
      ) : showNotice ? (
        <>
          <Check size={13} strokeWidth={2} aria-hidden="true" />
          <span role="status" className="text-[11px] font-medium">
            {notice}
          </span>
        </>
      ) : justSaved ? (
        <Check size={15} strokeWidth={2} aria-hidden="true" />
      ) : showError ? (
        <>
          <AlertCircle size={13} strokeWidth={2} aria-hidden="true" />
          <span className="text-[11px] font-medium">{errorLabel}</span>
        </>
      ) : (
        <Voicemail size={16} strokeWidth={1.85} aria-hidden="true" />
      )}
    </button>
  )
}
