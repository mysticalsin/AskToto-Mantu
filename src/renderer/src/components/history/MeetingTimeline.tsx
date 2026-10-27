import { useEffect } from 'react'
import { MeetingTimelineRow } from './MeetingTimelineRow'
import { refreshCallTypes } from './call-type-store'

/** The meetings listed on an entity's record page, each with its call-type chip. Loads the call types once. */
export function MeetingTimeline({
  meetings,
  onOpen
}: {
  meetings: ReadonlyArray<{ file: string; date?: string; title?: string }>
  onOpen?: (file: string) => void
}): JSX.Element {
  useEffect(() => void refreshCallTypes(), [])
  return (
    <div className="flex flex-col gap-0.5">
      {meetings.map((m) => (
        <MeetingTimelineRow key={m.file} file={m.file} date={m.date} title={m.title} onOpen={onOpen} />
      ))}
    </div>
  )
}
