import type { TranscriptLine } from '../transcript-line'
import type { ChecklistItem } from './types'

export const LOCAL_ITEMS: readonly ChecklistItem[] = []

export type LocalChecklist = Partial<Record<ChecklistItem, { t: number; quote: string }>>

export function localChecklist(_lines: readonly TranscriptLine[]): LocalChecklist {
  return {}
}
