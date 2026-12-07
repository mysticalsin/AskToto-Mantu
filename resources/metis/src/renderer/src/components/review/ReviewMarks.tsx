import { useSyncExternalStore } from 'react'
import { Bookmark } from 'lucide-react'
import type { TranscriptLine } from '@shared/ipc'
import { liveMeetingMarks } from '../../lib/meeting-marks-live'
import { clock } from './review-format'

/** The line a mark points at: the first one at or after it, or the last when the mark came after every line. */
export function lineAtMark(lines: readonly Pick<TranscriptLine, 't'>[], t: number): number | null {
  if (lines.length === 0) return null
  const i = lines.findIndex((l) => l.t >= t)
  return i === -1 ? lines.length - 1 : i
}

/** The meeting's marked moments, in time order. Renders nothing when none were marked. A click opens the transcript there. */
export function ReviewMarks({
  startedAt,
  speechLines,
  onJump
}: {
  startedAt: number | null | undefined
  speechLines: readonly TranscriptLine[]
  onJump: (lineT: number) => void
}): JSX.Element | null {
  useSyncExternalStore(liveMeetingMarks.subscribe, liveMeetingMarks.get, liveMeetingMarks.get)
  const marks = liveMeetingMarks.forMeeting(startedAt)
  if (marks.length === 0) return null
  return (
    <section aria-label="Marked moments" data-review-marks className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[color:var(--color-ink-3)]">
        <Bookmark size={11} /> Marked moments
      </div>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {marks.map((m) => {
          const at = lineAtMark(speechLines, m.t)
          const target = at === null ? null : (speechLines[at]?.t ?? null)
          return (
            <li key={m.t}>
              <button
                type="button"
                disabled={target === null}
                onClick={() => target !== null && onJump(target)}
                className="no-drag focus-ring flex w-full items-baseline gap-2 rounded-lg px-2 py-1 text-left text-[13px] text-[color:var(--color-ink)] hover:bg-white/[0.06]"
              >
                <span className="shrink-0 tabular-nums text-[color:var(--color-ink-3)]">{clock(m.t)}</span>
                <span className="min-w-0 flex-1">{m.note || 'Marked moment'}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
