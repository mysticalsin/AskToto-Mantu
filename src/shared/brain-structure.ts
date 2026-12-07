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
  | { op: 'company-status' }
  | { op: 'bind-server'; id: string }

/** Settings and IPC view of the personal brain layout. No meeting text. */
export interface BrainStructureView {
  line: string
  items: string[]
  progress: string
  ok?: boolean
  error?: string
}

/** One line for Settings. Zero findings is the healthy state. */
export function healthStatusLine(itemCount: number): string {
  if (itemCount === 0) return 'Organized'
  return `${itemCount} items need a look`
}

/** Fixed status sentences. They never include a path or meeting text. */
export const BRAIN_RESTORE_FAILED = 'Could not restore the previous layout.'
export const BRAIN_REORGANIZE_FAILED = 'Could not reorganize the brain.'
export const BRAIN_LAYOUT_INCOMPLETE = 'The layout may be incomplete.'
export const BRAIN_STATUS_UNREAD = 'Could not read the brain status.'
