import { useEffect, useRef, useState } from 'react'
import { Check, RotateCcw, Save } from 'lucide-react'
import type { AnswerState } from '../../lib/ask-types'
import { confirmAction } from '../../lib/navigation-guard'
import type { ConfirmActionInput, NavigationGuardService } from '../../lib/navigation-guard'
import { TextButton } from '../ui'

/** Why Save is unavailable for a meeting that captured no speech. */
export const NOTHING_TO_SAVE = 'Nothing to save: no speech was heard.'

/** Shown when a listen has no speech, so Generate and Save are not silent no-ops. */
export const NOTHING_TO_SAVE_OR_GENERATE = 'Nothing was transcribed, so there is nothing to generate or save.'

export const ALREADY_SAVED = 'Already saved to your meetings folder.'

/** MEETINGS-FR-27: a meeting saves on its own at Stop, so the Review row says Saved instead of a greyed Save. */
export const SAVED_LABEL = 'Saved'
export const SAVED_TITLE = 'Saved automatically to your meetings folder.'

export const WAIT_FOR_SUMMARY = 'Wait for the summary to finish before saving.'

export const COACHING_FAILED = 'Could not generate coaching.'

export const SAVE_FAILED = 'Could not save this meeting.'

export const EMPTY_DISREGARD_CONFIRMATION: ConfirmActionInput = {
  title: 'Disregard',
  message: 'No speech was heard in this meeting. Disregarding it removes it for good.',
  confirmLabel: 'Disregard',
  destructive: true
}

export function EmptyMeetingNote(): JSX.Element {
  return (
    <span role="status" className="text-[11px] text-[color:var(--color-ink-3)]">
      {NOTHING_TO_SAVE_OR_GENERATE}
    </span>
  )
}

/** True when a non-provisional line has speech. Blank and provisional lines cannot start coaching. */
export function coachingCanGenerate(lines: readonly { provisional?: boolean; text: string }[]): boolean {
  return lines.some((line) => line.provisional !== true && line.text.trim().length > 0)
}

function safeNotice(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message.trim() : ''
  if (!message || message.length > 160 || /[\\/\n\r]/.test(message)) return fallback
  return message
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

/**
 * Idle cold-call coaching. No speech: say so, with no Generate. Speech: a click is pending immediately,
 * and a rejection or throw becomes a visible error. A handler that starts coaching clears this via `coaching`.
 */
export function ColdCallIdle({
  canGenerate,
  onRetryCoaching,
  coaching
}: {
  canGenerate: boolean
  onRetryCoaching?: () => void | Promise<unknown>
  coaching: AnswerState | null
}): JSX.Element {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)
  const busy = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    busy.current = false
    setPending(false)
    setError(null)
  }, [coaching])

  if (!canGenerate) {
    return (
      <div className="flex items-center justify-between gap-2 py-1">
        <span className="text-[13px] text-[color:var(--color-ink-3)]">{NOTHING_TO_SAVE_OR_GENERATE}</span>
      </div>
    )
  }

  const onClick = (): void => {
    if (!onRetryCoaching || busy.current) return
    busy.current = true
    setError(null)
    setPending(true)
    let result: unknown
    try {
      result = onRetryCoaching()
    } catch (caught) {
      setPending(false)
      setError(safeNotice(caught, COACHING_FAILED))
      queueMicrotask(() => {
        busy.current = false
      })
      return
    }
    if (!isThenable(result)) return
    void Promise.resolve(result).then(
      () => undefined,
      (caught: unknown) => {
        if (!mounted.current) return
        busy.current = false
        setPending(false)
        setError(safeNotice(caught, COACHING_FAILED))
      }
    )
  }

  if (pending) {
    return (
      <div
        data-coaching-pending="true"
        role="status"
        aria-busy="true"
        className="py-1 text-[13px] text-[color:var(--color-ink-2)]"
      >
        Writing…
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-1 py-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] text-[color:var(--color-ink-3)]">No coaching notes yet.</span>
        {onRetryCoaching && (
          <TextButton icon={RotateCcw} onClick={onClick}>
            Generate
          </TextButton>
        )}
      </div>
      {error && (
        <span role="alert" className="text-[12px] text-[var(--color-danger)]">
          {error}
        </span>
      )}
    </div>
  )
}

/** Why Save cannot run, or undefined when the button should be enabled. */
export function saveBlockedReason(
  lines: number,
  savedPath: string | null | undefined,
  streaming: boolean
): string | undefined {
  if (savedPath) return ALREADY_SAVED
  if (streaming) return WAIT_FOR_SUMMARY
  if (lines === 0) return NOTHING_TO_SAVE_OR_GENERATE
  return undefined
}

/** Quiet mark for a meeting that is already saved. Not a control: there is nothing left to do. */
function SavedMark(): JSX.Element {
  return (
    <span
      role="status"
      title={SAVED_TITLE}
      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-[color:var(--color-ink-2)]"
    >
      <Check size={11} aria-hidden="true" className="text-[var(--color-success)]" />
      {SAVED_LABEL}
    </span>
  )
}

/**
 * Save for the meeting on screen. Disabled with a reason, and busy from the click until a promise settles.
 * Once the meeting is saved (automatically at Stop, or by this button) it turns into the Saved mark.
 */
export function ReviewSaveButton({
  onSave,
  lines,
  savedPath,
  streaming
}: {
  onSave: () => void
  lines: number
  savedPath?: string | null
  streaming: boolean
}): JSX.Element {
  const [phase, setPhase] = useState<'idle' | 'saving' | 'error'>('idle')
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)
  const busy = useRef(false)
  useEffect(
    () => () => {
      mounted.current = false
    },
    []
  )
  const blocked = saveBlockedReason(lines, savedPath, streaming)
  if (savedPath && phase !== 'saving') return <SavedMark />
  const onClick = (): void => {
    if (blocked || busy.current) return
    busy.current = true
    setError(null)
    setPhase('saving')
    let result: unknown
    try {
      result = onSave() as unknown
    } catch (caught) {
      setPhase('error')
      setError(safeNotice(caught, SAVE_FAILED))
      queueMicrotask(() => {
        busy.current = false
      })
      return
    }
    if (!isThenable(result)) {
      queueMicrotask(() => {
        busy.current = false
        if (mounted.current) setPhase('idle')
      })
      return
    }
    void Promise.resolve(result).then(
      () => {
        if (!mounted.current) return
        busy.current = false
        setPhase('idle')
      },
      (caught: unknown) => {
        if (!mounted.current) return
        busy.current = false
        setPhase('error')
        setError(safeNotice(caught, SAVE_FAILED))
      }
    )
  }
  const label = phase === 'saving' ? 'Saving…' : 'Save'
  const reason = phase === 'saving' ? 'Saving…' : blocked
  return (
    <span className="inline-flex items-center gap-1">
      <TextButton
        icon={Save}
        onClick={onClick}
        disabled={reason !== undefined}
        title={reason}
        ariaLabel={blocked && phase !== 'saving' ? `Save. ${blocked}` : label}
      >
        {label}
      </TextButton>
      {error ? (
        <span role="alert" className="text-[11px] text-[var(--color-danger)]">
          {error}
        </span>
      ) : null}
    </span>
  )
}

export const emptyMeeting = {
  Note: EmptyMeetingNote,
  SaveButton: ReviewSaveButton,
  ColdCall: ColdCallIdle,
  canGenerate: coachingCanGenerate
}

/**
 * True when Disregard may go ahead: a meeting with speech or a saved copy keeps the existing flow (main asks
 * before deleting saved files), an empty unsaved one asks first.
 */
export async function confirmEmptyDisregard(
  guard: NavigationGuardService,
  lineCount: number,
  savedPath?: string | null
): Promise<boolean> {
  return lineCount > 0 || !!savedPath || confirmAction(guard, EMPTY_DISREGARD_CONFIRMATION)
}

/** The Disregard button's click handler: runs `onDiscard` once confirmEmptyDisregard allows it. */
export function disregardHandler(
  guard: NavigationGuardService,
  lineCount: number,
  onDiscard?: () => void,
  savedPath?: string | null
): () => void {
  return () => {
    void confirmEmptyDisregard(guard, lineCount, savedPath).then((ok) => {
      if (ok) onDiscard?.()
    })
  }
}
