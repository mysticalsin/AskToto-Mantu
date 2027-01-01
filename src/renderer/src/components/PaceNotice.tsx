/** Shown once per meeting when this computer cannot transcribe as fast as people speak. Nothing is switched. */
import { useEffect, useState } from 'react'
import type { SpeechModelsReply } from '@shared/speech-model-cards'

const POLL_MS = 10_000
export const PACE_NOTICE =
  'The transcript is running behind. A lighter model is available in Settings, Speech & dictation.'
/** Kept outside the component: the view is closed and reopened during a meeting. */
let dismissedMeeting = 0

export function PaceNotice(): JSX.Element | null {
  const [meeting, setMeeting] = useState<number | null>(null)
  useEffect(() => {
    let live = true
    const read = (): void => {
      const toto = (window as { toto?: { speechModels?: (r: { action: 'pace' }) => Promise<SpeechModelsReply> } }).toto
      void toto
        ?.speechModels?.({ action: 'pace' })
        .then(({ pace }) => {
          if (live) setMeeting(pace.behind && pace.meeting !== dismissedMeeting ? pace.meeting : null)
        })
        .catch(() => undefined)
    }
    const poll = setInterval(read, POLL_MS)
    return () => {
      live = false
      clearInterval(poll)
    }
  }, [])
  if (meeting === null) return null
  return (
    <div role="status" className="flex items-start gap-2 text-[12px] leading-snug text-[color:var(--color-ink-2)]">
      <span>{PACE_NOTICE}</span>
      <button
        type="button"
        className="no-drag focus-ring shrink-0 font-semibold"
        onClick={() => {
          dismissedMeeting = meeting
          setMeeting(null)
        }}
      >
        OK
      </button>
    </div>
  )
}
