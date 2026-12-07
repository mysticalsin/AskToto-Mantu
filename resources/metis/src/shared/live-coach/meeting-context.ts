import { z } from 'zod'

/** How long a live context read may wait on the brain. Listen never waits on this. */
export const COACH_CONTEXT_BUDGET_MS = 1_500
/** A repeated ask during the same meeting reuses the last read. */
export const COACH_CONTEXT_CACHE_MS = 60_000

/**
 * News the coach may show. These sources already exist in company intel. Anything else, including a
 * profile, is not company news. No new network call is added to fill this.
 */
export const COACH_NEWS_SOURCE_IDS = [
  'gdelt-news',
  'company-newsroom',
  'publisher-feeds',
  'job-boards',
  'sec-edgar'
] as const
export type CoachNewsSourceId = (typeof COACH_NEWS_SOURCE_IDS)[number]

/** Set when no cached news headline was available. The panel shows nothing for news in that case. */
export const COACH_NEWS_GAP = 'no-cached-news' as const

const PersonSchema = z.object({ name: z.string().min(1).max(120), role: z.string().max(120).nullable() }).strict()
const DealSchema = z.object({ name: z.string().min(1).max(160), stage: z.string().max(80) }).strict()
const MeetingSchema = z
  .object({
    date: z.string().max(40),
    recap: z.string().min(1).max(180),
    followUps: z.array(z.string().min(1).max(180)).max(6)
  })
  .strict()
const WinSchema = z.object({ text: z.string().min(1).max(240), source: z.string().min(1).max(120) }).strict()
const NewsSchema = z
  .object({
    text: z.string().min(1).max(240),
    source: z.string().min(1).max(80),
    date: z.string().max(40).nullable()
  })
  .strict()

export const CoachMeetingContextSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('ready'),
      company: z.string().min(1).max(80),
      accountId: z.string().min(1).max(80),
      people: z.array(PersonSchema).max(8),
      deals: z.array(DealSchema).max(6),
      meetings: z.array(MeetingSchema).max(4),
      wins: z.array(WinSchema).max(2),
      news: z.array(NewsSchema).max(5),
      newsGap: z.literal(COACH_NEWS_GAP).nullable()
    })
    .strict(),
  z
    .object({
      kind: z.literal('none'),
      company: z.string().min(1).max(80),
      line: z.string().min(1).max(160),
      newsGap: z.literal(COACH_NEWS_GAP).nullable()
    })
    .strict(),
  z.object({ kind: z.literal('empty'), newsGap: z.literal(COACH_NEWS_GAP).nullable() }).strict(),
  z.object({ kind: z.literal('loading'), title: z.string().min(1).max(120) }).strict(),
  z.object({ kind: z.literal('unavailable') }).strict()
])
export type CoachMeetingContext = z.infer<typeof CoachMeetingContextSchema>

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The calm empty state. Null when there is no company name to put in it. */
export function noHistoryLine(company: string): string | null {
  const name = oneLine(company)
  if (!name || name.length > 80) return null
  return `No history with ${name} yet`
}

/** A saved-meeting basename. A path, a blank, or any other extension is refused. */
export function coachMeetingFileOk(file: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.md$/.test(file)
}
