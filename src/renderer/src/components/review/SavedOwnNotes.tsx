import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { TranscriptLine } from '@shared/ipc'
import { lineAtMark } from './ReviewMarks'
import { savedLinesChanged } from './useReviewLines'

const MARKS_HEADING = '## Marked moments'
const MARK_TIME = /^- (\d\d):(\d\d):(\d\d)(?::|$)/

/** The line a saved mark points at. The file keeps the local clock time only; the first line gives the day. */
function markedLine(lines: readonly Pick<TranscriptLine, 't'>[], row: string): number | null {
  const time = MARK_TIME.exec(row)
  const first = lines[0]?.t
  if (!time || first === undefined) return null
  const at = new Date(first)
  at.setHours(Number(time[1]), Number(time[2]), Number(time[3]), 0)
  // A meeting that ran over midnight.
  if (at.getTime() < first - 12 * 3_600_000) at.setDate(at.getDate() + 1)
  const i = lineAtMark(lines, at.getTime())
  return i === null ? null : (lines[i]?.t ?? null)
}

/** The person's own sections of a saved meeting that its summary does not hold, as they stand in the file. */
export function SavedOwnNotes({
  file,
  speechLines = [],
  onJump,
  before = null
}: {
  file: string
  speechLines?: readonly TranscriptLine[]
  /** A click on a marked moment opens the transcript there. */
  onJump?: (lineT: number) => void
  /** The marked moments as this window holds them: shown until the file is read, and while the file's own sections
   *  lack them. A meeting with a summary keeps its marks in the summary, which the page after a call draws without. */
  before?: ReactNode
}): JSX.Element | null {
  const [read, setRead] = useState<{ file: string; text: string } | null>(null)
  // A rewritten summary or an edit of the notes on screen: the file is read again.
  const changed = useSyncExternalStore(savedLinesChanged.subscribe, savedLinesChanged.get, savedLinesChanged.get)
  useEffect(() => {
    let live = true
    void Promise.resolve(window.toto?.recallRead(file))
      .then((saved) => {
        if (live && saved?.ok) setRead({ file, text: saved.ownNotes ?? '' })
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [file, changed])
  if (read?.file !== file) return <>{before}</>
  const liveMarks = read.text.split('\n').some((row) => row.trim() === MARKS_HEADING) ? null : before
  if (!read.text) return <>{liveMarks}</>
  let marks = false
  const own = (
    <section aria-label="Your notes" data-review-own-notes className="flex flex-col gap-0.5">
      {read.text.split('\n').map((row, i) => {
        if (row.startsWith('## ')) {
          marks = row.trim() === MARKS_HEADING
          return (
            <div
              key={i}
              className="mt-1 text-[11px] font-semibold uppercase tracking-wide text-[color:var(--color-ink-3)]"
            >
              {row.slice(3)}
            </div>
          )
        }
        if (!row.startsWith('- ')) return null
        const target = marks && onJump ? markedLine(speechLines, row.trim()) : null
        const look = 'break-words px-2 text-[13px] text-[color:var(--color-ink)]'
        return target === null ? (
          <div key={i} className={look}>
            {row.slice(2)}
          </div>
        ) : (
          <button
            key={i}
            type="button"
            onClick={() => onJump?.(target)}
            className={`no-drag focus-ring rounded-lg text-left hover:bg-white/[0.06] ${look}`}
          >
            {row.slice(2)}
          </button>
        )
      })}
    </section>
  )
  return (
    <>
      {own}
      {liveMarks}
    </>
  )
}
