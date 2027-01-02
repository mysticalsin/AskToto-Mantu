// Every meeting the loaded data knows by file, so a claim that carries only its file can be shown by the
// meeting's title and date.
import type { DashboardData, MeetingRef } from '../types/data'
import { slug } from './slug.ts'

export interface SourceInfo {
  title: string
  date: string
  /** The meeting's own key, as stored: what the app is asked to open. */
  file?: string
}
export type SourceIndex = ReadonlyMap<string, SourceInfo>

export function sourceIndex(data: DashboardData): SourceIndex {
  const index = new Map<string, SourceInfo>()
  const add = (file: string | undefined, title: string, date: string): void => {
    if (file && title) index.set(slug(file), { title, date, file })
  }
  // Feed titles are shortened, so the full titles of calls and entity refs are written over them.
  for (const m of data.meetings_feed ?? []) if (m.title24) index.set(m.slug, { title: m.title24, date: m.date, file: m.file })
  for (const e of [...(data.accounts ?? []), ...(data.people ?? []), ...(data.deals ?? [])]) {
    for (const m of (e.meetings ?? []) as MeetingRef[]) add(m.file, m.title, m.date)
  }
  for (const c of data.calls ?? []) add(c.file, c.title, c.date)
  return index
}
