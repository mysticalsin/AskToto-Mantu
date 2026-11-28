import { useEffect, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { useAudioDeviceCounts } from '../../components/CaptureRightRow'
import { useCoachSourcesList } from '../../lib/live-coach/use-coach-sources-list'
import { useOrgCoachingOff } from '../../lib/live-coach/use-org-coaching'
import { useCompanyIntelSources } from '../../lib/live-coach/use-company-intel-sources'
import { CoachSourcesSection } from './CoachSourcesSection'
import { CompanyIntelSection } from './CompanyIntelSection'
import { LiveCoachSection } from './LiveCoachSection'
import { PreMeetingRecapSection } from './PreMeetingRecapSection'

/** Settings → Coach: every coach control in one place. The coach is off until the owner turns it on here. */
export function CoachTab({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings>
}): JSX.Element {
  const orgCoachingOff = useOrgCoachingOff()
  const sources = useCoachSourcesList()
  const intelSources = useCompanyIntelSources()
  const audioDevices = useAudioDeviceCounts()
  const noAudio: boolean | null =
    audioDevices == null ? null : audioDevices.input === 0 && audioDevices.output === 0
  const [asking, setAsking] = useState(false)
  const [calendarReady, setCalendarReady] = useState<boolean | null>(null)
  useEffect(() => {
    let live = true
    const read = typeof window === 'undefined' ? undefined : window.toto?.authStatus
    if (typeof read !== 'function') return
    void read()
      .then((status) => {
        if (live) setCalendarReady(status?.signedIn === true)
      })
      .catch(() => {
        if (live) setCalendarReady(false)
      })
    return () => {
      live = false
    }
  }, [])
  // The question is only for an unlocked coach that is still off. Anything else drops it.
  useEffect(() => {
    const locked = orgCoachingOff || settings.liveCoach || settings.managedKeys.includes('liveCoach') || noAudio
    if (locked) setAsking(false)
  }, [orgCoachingOff, settings.liveCoach, settings.managedKeys, noAudio])
  // Turning the coach on asks first. Accept saves the switch on; Refuse drops it back to off and saves nothing.
  const answer = (accepted: boolean): void => {
    setAsking(false)
    if (accepted && !noAudio) void patch({ liveCoach: true })
  }
  return (
    <>
      <LiveCoachSection
        settings={settings}
        patch={(p) => {
          if (p.liveCoach === false) setAsking(false)
          void patch(p)
        }}
        orgCoachingOff={orgCoachingOff}
        asking={asking}
        onAsk={() => setAsking(true)}
        onAnswer={answer}
        audioDevices={audioDevices}
      />
      <PreMeetingRecapSection settings={settings} patch={(p) => void patch(p)} calendarReady={calendarReady} />
      {/* Every switch here starts off, and the coach reads from none of them until it is on too. */}
      <CoachSourcesSection sources={sources} settings={settings} patch={patch} noAudio={noAudio} />
      {/* Company intel: its own switch per source, every one off, and none read while the coach is off. */}
      <CompanyIntelSection sources={intelSources} settings={settings} patch={patch} noAudio={noAudio} />
    </>
  )
}
