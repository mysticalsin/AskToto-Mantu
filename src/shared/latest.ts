/**
 * The lists of a brain record are in the order the meetings were read, so their end is not the newest one: an old
 * recording can be read today. The latest day counts; on one day the later file name, which carries the time.
 * An entry without a date is the latest only when none has one.
 */
type Dated = { file: string; date: string }

const rank = ({ date, file }: Dated): string => `${date.slice(0, 10)}\n${file.slice(file.lastIndexOf('/') + 1)}`

/** Oldest first. */
export function byDate<T>(items: readonly T[], meetingOf: (item: T) => Dated): T[] {
  return [...items].sort((a, b) => {
    const [x, y] = [meetingOf(a), meetingOf(b)]
    if (!x.date !== !y.date) return x.date ? 1 : -1
    return rank(x).localeCompare(rank(y))
  })
}

export const latestMeeting = <T extends Dated>(meetings: readonly T[]): T | undefined =>
  byDate(meetings, (m) => m).at(-1)

/** For entries that name their meeting's file and hold no date of their own. Oldest first. */
export function byMeetingDate<T extends { meeting: string }>(items: readonly T[], meetings: readonly Dated[]): T[] {
  const dates = new Map(meetings.map((m) => [m.file, m.date]))
  return byDate(items, (item) => ({ file: item.meeting, date: dates.get(item.meeting) ?? '' }))
}
