import { useCallback, useEffect, useState } from 'react'
import type { MeetingRecordPromptPayload } from '@shared/meeting-record-prompt'
import { ExternalPreBriefPopup, type ExternalPreBriefPopupProps } from './ExternalPreBriefPopup'
import { MeetingRecordPrompt } from './MeetingRecordPrompt'

export interface MeetingOverlayPromptsProps extends ExternalPreBriefPopupProps {
  listening: boolean
  onRecordFromPrompt: () => void
}

/** Hosts both the T-10 external pre-brief card and the T=0 "Record this meeting?" prompt. */
export function MeetingOverlayPrompts({
  listening,
  onRecordFromPrompt,
  ...preBriefProps
}: MeetingOverlayPromptsProps): JSX.Element {
  const [recordPrompt, setRecordPrompt] = useState<MeetingRecordPromptPayload | null>(null)
  useEffect(() => window.toto?.onMeetingRecordPrompt?.(setRecordPrompt) ?? (() => {}), [])
  const dismissRecordPrompt = useCallback(() => setRecordPrompt(null), [])
  const acceptRecordPrompt = useCallback(() => {
    setRecordPrompt(null)
    onRecordFromPrompt()
  }, [onRecordFromPrompt])
  return (
    <>
      <MeetingRecordPrompt
        payload={recordPrompt}
        listening={listening}
        onRecord={acceptRecordPrompt}
        onDismiss={dismissRecordPrompt}
      />
      <ExternalPreBriefPopup {...preBriefProps} />
    </>
  )
}
