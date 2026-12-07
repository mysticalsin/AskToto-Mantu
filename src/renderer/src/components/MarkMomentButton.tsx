import { useEffect, useRef, useState } from 'react'
import { Bookmark } from 'lucide-react'
import { MARK_NOTE_MAX } from '@shared/meeting-marks'
import { liveMeetingMarks } from '../lib/meeting-marks-live'

const NOTE_WINDOW_MS = 8_000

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
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const seenMeeting = useRef(startedAt)
  if (seenMeeting.current !== startedAt) {
    seenMeeting.current = startedAt
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    setPending(null)
    setDraft('')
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
  const close = (): void => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    setPending(null)
    setDraft('')
  }
  const mark = (): void => {
    const added = typeof startedAt === 'number' ? liveMeetingMarks.add(startedAt) : null
    if (!added) return
    setDraft('')
    setPending(added.t)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(close, NOTE_WINDOW_MS)
  }
  const save = (): void => {
    if (pending !== null && typeof startedAt === 'number' && draft.trim()) {
      liveMeetingMarks.setNote(startedAt, pending, draft)
    }
    close()
  }
  const label = markLabel(count)
  return (
    <span className="relative inline-flex">
      <button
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
      {pending !== null ? (
        <input
          autoFocus
          value={draft}
          maxLength={MARK_NOTE_MAX}
          placeholder="Marked. Add a note (optional)"
          aria-label="Note for this marked moment"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') save()
            else if (e.key === 'Escape') close()
          }}
          onBlur={save}
          className={[
            'no-drag focus-ring absolute left-0 top-full z-20 mt-1 w-[220px] rounded-lg',
            'border border-[var(--color-hair-soft)] bg-[var(--color-mark-note)] px-2 py-1',
            'text-[12px] text-[color:var(--color-ink)]'
          ].join(' ')}
        />
      ) : null}
    </span>
  )
}
