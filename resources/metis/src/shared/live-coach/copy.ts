import type { ChecklistItem, CueType } from './types'

/** Seam: the real table arrives with the copy step. */
export const LIVE_COACH_COPY = {} as const

export interface CueDetail {
  item?: ChecklistItem
  minutes?: number
  by?: 'you' | 'them'
  text?: string
  timed?: boolean
  clarity?: 'long-question' | 'clarity-check'
}

export function cueText(_type: CueType, _detail: CueDetail = {}): string {
  return ''
}
