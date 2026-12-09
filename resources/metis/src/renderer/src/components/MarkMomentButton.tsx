import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Bookmark } from 'lucide-react'
import { MARK_NOTE_MAX } from '@shared/meeting-marks'
import { liveMeetingMarks } from '../lib/meeting-marks-live'

const NOTE_WINDOW_MS = 8_000
const POPOVER_WIDTH_PX = 220
const POPOVER_MARGIN_PX = 8
const POPOVER_GAP_PX = 6

function markPhrase(count: number): string {
  if (count === 1) return '1 mark'
  if (count > 1) return `${count} marks`
  return ''
}

function markLabel(count: number): string {
  const phrase = markPhrase(count)
  return phrase ? `Mark this moment, ${phrase}` : 'Mark this moment'
}

/**
 * Meeting bar: drops a bookmark at this instant, then offers a one-line note for a few seconds. The mark is kept
 * either way, so a click costs nothing; Enter adds the note and Escape keeps the mark without one. The count is how
 * many marks this meeting has stored, including one that has not reached main yet. The digit sits on an opaque dark
 * chip inside the button, so it stays readable on the filled bookmark.
 */
export function MarkMomentButton({ startedAt }: { startedAt: number | null | undefined }): JSX.Element {
  const [pending, setPending] = useState<number | null>(null)
  const [draft, setDraft] = useState('')
  const [count, setCount] = useState(0)
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number } | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const cancelledRef = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const seenMeeting = useRef(startedAt)
  if (seenMeeting.current !== startedAt) {
    seenMeeting.current = startedAt
    cancelledRef.current = false
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    setPending(null)
    setDraft('')
    setPopoverPos(null)
  }
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    []
  )
  useEffect(() => {
    const sync = (): void => setCount(liveMeetingMarks.forMeeting(startedAt).length)
    sync()
    return liveMeetingMarks.subscribe(sync)
  }, [startedAt])

  const measurePopover = (): { top: number; left: number } | null => {
    const rect = buttonRef.current?.getBoundingClientRect?.()
    if (!rect) return null
    const viewportWidth =
      typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0
        ? window.innerWidth
        : 880
    const maxLeft = Math.max(POPOVER_MARGIN_PX, viewportWidth - POPOVER_WIDTH_PX - POPOVER_MARGIN_PX)
    return {
      top: Math.round(rect.bottom + POPOVER_GAP_PX),
      left: Math.max(POPOVER_MARGIN_PX, Math.min(Math.round(rect.left), maxLeft))
    }
  }

  useLayoutEffect(() => {
    if (pending === null) return
    setPopoverPos(measurePopover())
  }, [pending])

  const close = (): void => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    setPending(null)
    setDraft('')
    setPopoverPos(null)
  }
  const mark = (): void => {
    const added = typeof startedAt === 'number' ? liveMeetingMarks.add(startedAt) : null
    if (!added) return
    cancelledRef.current = false
    setDraft('')
    setPopoverPos(measurePopover())
    setPending(added.t)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(close, NOTE_WINDOW_MS)
  }
  const save = (): void => {
    if (cancelledRef.current) return
    if (pending !== null && typeof startedAt === 'number' && draft.trim()) {
      liveMeetingMarks.setNote(startedAt, pending, draft)
    }
    close()
  }
  const label = markLabel(count)
  // Portal into the overlay root outside .aw-widget's overflow:hidden so the note input is never
  // clipped, while keeping data-overlay visible to useAutoResize. Falls back to document.body.
  const portalHost =
    buttonRef.current?.closest?.('[data-surface-view]') ??
    (typeof document !== 'undefined' ? document.body : null)
  const noteInput =
    pending !== null ? (
      <input
        autoFocus
        data-overlay
        value={draft}
        maxLength={MARK_NOTE_MAX}
        placeholder="Marked. Add a note (optional)"
        aria-label="Note for this marked moment"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault?.()
            save()
          } else if (e.key === 'Escape') {
            e.preventDefault?.()
            e.stopPropagation?.()
            e.nativeEvent?.stopPropagation?.()
            cancelledRef.current = true
            close()
          }
        }}
        onBlur={save}
        style={portalHost && popoverPos ? { top: popoverPos.top, left: popoverPos.left } : undefined}
        className={[
          portalHost ? 'fixed z-50 shadow-lg' : 'absolute left-0 top-full z-20 mt-1',
          'no-drag focus-ring w-[220px] rounded-lg',
          'border border-[var(--color-hair-soft)] bg-[var(--color-mark-note)] px-2 py-1',
          'text-[12px] text-[color:var(--color-ink)]'
        ].join(' ')}
      />
    ) : null

  return (
    <span className="relative inline-flex">
      <button
        ref={buttonRef}
        type="button"
        title={label}
        aria-label={label}
        data-bar-moment
        onClick={mark}
        className={[
          'no-drag focus-ring relative grid place-items-center rounded-[10px] p-1',
          'text-[color:var(--color-ink-3)] transition-colors duration-[var(--duration-hover)]',
          'hover:text-[color:var(--color-ink)]'
        ].join(' ')}
      >
        <Bookmark size={16} strokeWidth={1.85} fill={count > 0 ? 'currentColor' : 'none'} />
        {count > 0 ? (
          <span
            data-mark-count={count}
            aria-hidden="true"
            className={[
              'pointer-events-none absolute right-0 top-0 min-w-[14px] rounded-full px-0.5',
              'bg-[var(--color-coach-surface-top)] text-center text-[11px] font-semibold',
              'leading-[14px] text-[color:var(--color-ink)]'
            ].join(' ')}
          >
            {count}
          </span>
        ) : null}
      </button>
      <span className="sr-only" aria-live="polite">
        {markPhrase(count)}
      </span>
      {noteInput && portalHost ? createPortal(noteInput, portalHost) : noteInput}
    </span>
  )
}
