import type { TranscriptLine } from '../transcript-line'

export interface DetectedCommitment {
  by: 'you' | 'them'
  text: string
  t: number
}

export function detectCommitment(_line: TranscriptLine): DetectedCommitment | null {
  return null
}
