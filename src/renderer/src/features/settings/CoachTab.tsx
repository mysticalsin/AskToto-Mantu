import { useEffect, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { useCoachSourcesList } from '../../lib/live-coach/use-coach-sources-list'
import { useOrgCoachingOff } from '../../lib/live-coach/use-org-coaching'
import { useCompanyIntelSources } from '../../lib/live-coach/use-company-intel-sources'
import { CoachSourcesSection } from './CoachSourcesSection'
import { CompanyIntelSection } from './CompanyIntelSection'
import { LiveCoachSection } from './LiveCoachSection'
import { MonidPrepSection } from './MonidPrepSection'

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
  const [asking, setAsking] = useState(false)
  // The question is only for an unlocked coach that is still off. Anything else drops it.
  useEffect(() => {
    const locked = orgCoachingOff || settings.liveCoach || settings.managedKeys.includes('liveCoach')
    if (locked) setAsking(false)
  }, [orgCoachingOff, settings.liveCoach, settings.managedKeys])
  // Turning the coach on asks first. Accept saves the switch on; Refuse drops it back to off and saves nothing.
  const answer = (accepted: boolean): void => {
    setAsking(false)
    if (accepted) void patch({ liveCoach: true })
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
      />
      {/* Every switch here starts off, and the coach reads from none of them until it is on too. */}
      <CoachSourcesSection sources={sources} settings={settings} patch={patch} />
      {/* Company intel: its own switch per source, every one off, and none read while the coach is off. */}
      <CompanyIntelSection sources={intelSources} settings={settings} patch={patch} />
      {/* Monid.ai 360 meeting prep: opt-in LinkedIn attendee + company enrichment and Second Brain sync. */}
      <MonidPrepSection settings={settings} patch={patch} />
    </>
  )
}
