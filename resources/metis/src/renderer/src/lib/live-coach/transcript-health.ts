import type { TranscriptHealth } from '@shared/live-coach/types'

export interface TranscriptHealthInput {
  listening: boolean
  capturing: boolean
  paused: boolean
  error: string | null
  recognizerFailed: boolean
  listeningForMs: number
}

export function transcriptHealth(_i: TranscriptHealthInput): TranscriptHealth {
  return 'ok'
}
