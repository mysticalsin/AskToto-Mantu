import { talkShareView } from '@shared/live-coach/talk-share'
import { talkStats } from '@shared/talkstats'
import type { TranscriptLine } from '@shared/transcript-line'
import { formatDuration } from './review-format'

/**
 * Talk ratio: word share over real speech lines. Amber from 70%: in a client meeting, the one selling should not be the
 * one talking. Details on hover. It renders nothing unless the far side spoke, so a one-sided transcript never reads
 * "You spoke 100%".
 */
export function TalkShareChip({ lines }: { lines: readonly TranscriptLine[] }): JSX.Element | null {
  const s = talkStats([...lines])
  const view = talkShareView(lines, { farSideHeard: s.themWords > 0 })
  if (view.kind !== 'you') return null
  return (
    <span
      className="rounded-full bg-white/[0.06] px-2 py-0.5"
      title={`${s.youWords} of ${s.youWords + s.themWords} words · longest monologue ${formatDuration(s.longestMonologueSec)} · they asked ${s.themQuestions} question${s.themQuestions === 1 ? '' : 's'}`}
      style={view.pct >= 70 ? { color: 'var(--color-warn)' } : undefined}
    >
      You spoke {view.pct}%
    </span>
  )
}
