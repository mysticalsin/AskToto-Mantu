import { Calendar } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'
import { AgendaView } from '../../components/AgendaView'
import { Section } from '../../ui/Section'
import { DustConnectionRow } from './connections/DustConnectionRow'
import { MicrosoftAccountSection } from './MicrosoftAccountSection'

/**
 * Settings → Identity. Microsoft and Dust are the two sign-ins.
 * Today's agenda is the Outlook day from that Microsoft session (calendarToday).
 */
export function IdentityAccount({
  settings,
  patch,
  clearKey,
  refresh,
  onSignOut
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings> | void
  clearKey: (provider: ProviderId) => Promise<void>
  refresh: () => Promise<unknown> | void
  onSignOut?: () => void | Promise<void>
}): JSX.Element {
  return (
    <>
      <MicrosoftAccountSection onSignOut={onSignOut} />
      <Section title="Dust">
        <DustConnectionRow settings={settings} patch={patch} clearKey={clearKey} refresh={refresh} />
      </Section>
      <Section title="Today's agenda" icon={Calendar}>
        <AgendaView heading={false} />
      </Section>
    </>
  )
}
