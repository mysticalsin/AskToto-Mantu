import { RowDownloadButton } from './RowStatusChip'
import { CallTypeControl } from './CallTypeControl'
import type { RowHydration } from './hydration'
import type { MeetingSummary, RecallHit } from '@shared/ipc'

/** The History row's trailing controls that sit outside the row button: the call-type chip, then the download button. */
export function RowTrailing({
  meeting,
  hydration,
  onOpen,
  tabIndex
}: {
  meeting: MeetingSummary | RecallHit
  hydration: RowHydration | undefined
  onOpen: (file: string) => void
  tabIndex?: number
}): JSX.Element {
  return (
    <>
      <CallTypeControl file={meeting.file} tabIndex={tabIndex} />
      <RowDownloadButton meeting={meeting} hydration={hydration} onOpen={onOpen} />
    </>
  )
}
