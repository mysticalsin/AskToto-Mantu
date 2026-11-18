import type { TranscriptLine } from '../transcript-line'

export interface ClarityTrigger {
  kind: 'long-question' | 'clarity-check'
  t: number
}

export function clarityTrigger(_lines: readonly TranscriptLine[]): ClarityTrigger | null {
  return null
}
