import type { CallTypeListItem, CallTypeListResult } from '../../../src/shared/call-type-catalog'

export interface NeedingRow {
  file: string
  item: CallTypeListItem
}

/** Meetings waiting for a call type, newest first; a meeting without a date goes last. */
export function needingRows(map: CallTypeListResult): NeedingRow[] {
  return Object.entries(map)
    .filter(([, item]) => item.needsClassification)
    .map(([file, item]) => ({ file, item }))
    .sort((a, b) => (b.item.date ?? '').localeCompare(a.item.date ?? '') || a.file.localeCompare(b.file))
}

export const needingHeadline = (n: number): string =>
  n === 1 ? '1 meeting needs a call type' : `${n} meetings need a call type`
