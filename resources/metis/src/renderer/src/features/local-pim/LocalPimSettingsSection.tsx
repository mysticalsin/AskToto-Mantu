import { LOCAL_PIM_SETTINGS_COPY } from '@shared/local-pim'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'

/** Privacy consent. Off until the person turns it on. Turning it on does not prompt the operating system. */
export function LocalPimSettingsSection({
  enabled,
  managed,
  onChange
}: {
  enabled: boolean
  managed: boolean
  onChange: (enabled: boolean) => void
}): JSX.Element {
  return (
    <Section title="On this computer" desc={LOCAL_PIM_SETTINGS_COPY.desc}>
      <ToggleRow label={LOCAL_PIM_SETTINGS_COPY.label} on={enabled} onChange={onChange} disabled={managed} />
    </Section>
  )
}
