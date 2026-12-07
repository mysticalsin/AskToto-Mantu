import { talkStats } from '../talkstats'
import type { TranscriptLine } from '../transcript-line'

export type TalkShareView = { kind: 'none' } | { kind: 'mic-only' } | { kind: 'you'; pct: number }

/**
 * What a talk share may say about a call. Only a call where the far side was heard and spoke gives a percentage: a
 * one-sided transcript would read as "You spoke 100%" and say nothing about the conversation.
 */
export function talkShareView(lines: readonly TranscriptLine[], opts: { farSideHeard: boolean }): TalkShareView {
  if (!opts.farSideHeard) return { kind: 'mic-only' }
  const stats = talkStats([...lines])
  if (stats.youShare === null || stats.themWords === 0) return { kind: 'none' }
  return { kind: 'you', pct: Math.round(stats.youShare * 100) }
}
