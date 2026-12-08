import { useEffect, useState } from 'react'
import { Check, Square, Voicemail } from 'lucide-react'

export interface QuickVoiceMemoButtonProps {
  /** External recording state when controlled by parent. */
  recording?: boolean
  /** Called when the user starts recording a quick voice memo. */
  onStartRecording?: () => void | Promise<void>
  /** Called when the user stops recording and saves into Recall/Brain. */
  onStopAndSave?: (durationSec: number) => void | Promise<void>
  disabled?: boolean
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
  disabled = false
}: QuickVoiceMemoButtonProps): JSX.Element {
  const [internalRecording, setInternalRecording] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [justSaved, setJustSaved] = useState(false)

  const isRecording = controlledRecording ?? internalRecording

  useEffect(() => {
    if (!isRecording) {
      setElapsedSec(0)
      return
    }
    const id = setInterval(() => setElapsedSec((s) => s + 1), 1000)
    return () => clearInterval(id)
  }, [isRecording])

  const handleClick = async (): Promise<void> => {
    if (disabled) return
    if (!isRecording) {
      setJustSaved(false)
      if (controlledRecording === undefined) setInternalRecording(true)
      await onStartRecording?.()
      return
    }
    const duration = elapsedSec
    if (controlledRecording === undefined) setInternalRecording(false)
    await onStopAndSave?.(duration)
    setJustSaved(true)
    setTimeout(() => setJustSaved(false), 1800)
  }

  const label = isRecording
    ? `Stop voice memo (${formatDuration(elapsedSec)})`
    : justSaved
      ? 'Voice memo saved'
      : 'Quick voice memo'

  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={isRecording}
      disabled={disabled}
      data-quick-voice-memo
      onClick={() => void handleClick()}
      className={[
        'no-drag focus-ring inline-flex items-center gap-1.5 rounded-[10px] px-1.5 py-1',
        'transition-colors duration-[var(--duration-hover)] disabled:opacity-50',
        isRecording
          ? 'bg-[var(--color-danger-soft)] text-[color:var(--color-danger)]'
          : justSaved
            ? 'bg-[var(--color-success-soft)] text-[color:var(--color-success)]'
            : 'text-[color:var(--color-ink-3)] hover:text-[color:var(--color-ink)]'
      ].join(' ')}
    >
      {isRecording ? (
        <>
          <span
            aria-hidden="true"
            className="size-2 animate-pulse rounded-full bg-[var(--color-danger)]"
          />
          <Square size={12} fill="currentColor" aria-hidden="true" />
          <span className="text-[11px] font-semibold tabular-nums">{formatDuration(elapsedSec)}</span>
        </>
      ) : justSaved ? (
        <Check size={15} strokeWidth={2} aria-hidden="true" />
      ) : (
        <Voicemail size={16} strokeWidth={1.85} aria-hidden="true" />
      )}
    </button>
  )
}
