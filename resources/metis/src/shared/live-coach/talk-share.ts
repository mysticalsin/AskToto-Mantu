import type { TranscriptLine } from '../transcript-line'

export type TalkShareView = { kind: 'none' } | { kind: 'mic-only' } | { kind: 'you'; pct: number }

/** What a talk share may say about a call. Only a call with both sides heard gives a percentage. */
export function talkShareView(_lines: readonly TranscriptLine[], _opts: { farSideHeard: boolean }): TalkShareView {
  return { kind: 'none' }
}
