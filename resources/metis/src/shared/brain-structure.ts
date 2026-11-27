/** One channel for the Settings brain actions. Payloads carry no meeting text. */
export const BRAIN_STRUCTURE_IPC = 'brain-structure:op'

/** A page the user may explicitly send to the company brain. */
export interface CompanySharePage {
  type: string
  title: string
  body: string
  confidential: boolean
  transcript: boolean
}

export type BrainStructureRequest =
  | { op: 'status' }
  | { op: 'reorganize' }
  | { op: 'restore' }
  | { op: 'share-preview'; path: string }
  | { op: 'share'; path: string }

/** Settings and IPC view of the personal brain layout. No meeting text. */
export interface BrainStructureView {
  line: string
  items: string[]
  progress: string
  ok?: boolean
  error?: string
  /** True only when a finished move left a layout that can be put back. */
  canRestore?: boolean
}

/** One line for Settings. Zero findings is the healthy state. */
export function healthStatusLine(itemCount: number): string {
  if (itemCount === 0) return 'Organized'
  return `${itemCount} items need a look`
}
