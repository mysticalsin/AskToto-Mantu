import type { TranscriptLine } from '@shared/ipc'
import { talkStats } from '@shared/talkstats'
import { formatDuration } from './review-format'

/** Word share per person. A missing other side is said plainly, never as "you spoke 100%". */
export function TalkShareChip({
  lines,
  farSideCaptured
}: {
  lines: readonly TranscriptLine[]
  farSideCaptured?: boolean
}): JSX.Element | null {
  const stats = talkStats(lines, farSideCaptured === undefined ? undefined : { farSideCaptured })
  if (stats.farSideMissing) {
    return (
      <span className="rounded-full bg-white/[0.06] px-2 py-0.5" data-talk-share="missing">
        The other side wasn&apos;t captured.
      </span>
    )
  }
  if (stats.youShare === null) return null
  const pct = Math.round(stats.youShare * 100)
  const people = stats.people.map((person) => `${person.label} ${person.words}`).join(', ')
  const questions = `${stats.themQuestions} question${stats.themQuestions === 1 ? '' : 's'}`
  return (
    <span
      className="rounded-full bg-white/[0.06] px-2 py-0.5"
      data-talk-share="share"
      title={`${people} words · longest monologue ${formatDuration(stats.longestMonologueSec)} · they asked ${questions}`}
      style={pct >= 70 ? { color: 'var(--color-warn)' } : undefined}
    >
      You spoke {pct}%
    </span>
  )
}
