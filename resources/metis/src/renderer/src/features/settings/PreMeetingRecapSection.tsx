import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'

const copy = LIVE_COACH_COPY.recapSettings

/**
 * Settings → Coach: whether the five-minute recap appears.
 * External is on until turned off. Internal is off until turned on.
 * The company domain is the allowed email domain in Settings → Meetings. This section does not change Live coach.
 */
export function PreMeetingRecapSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch(p: Partial<PublicSettings>): void
}): JSX.Element {
  const keys = settings.managedKeys ?? []
  const externalLocked = keys.includes('preMeetingRecapExternal')
  const internalLocked = keys.includes('preMeetingRecapInternal')
  return (
    <Section title={copy.title}>
      <ToggleRow
        label={copy.external}
        on={settings.preMeetingRecapExternal}
        disabled={externalLocked}
        onChange={(on) => patch({ preMeetingRecapExternal: on })}
      />
      <p className="px-1 pb-2 text-[12px] leading-snug text-[color:var(--cl-muted-foreground)]">{copy.externalHint}</p>
      <ToggleRow
        label={copy.internal}
        on={settings.preMeetingRecapInternal}
        disabled={internalLocked}
        onChange={(on) => patch({ preMeetingRecapInternal: on })}
      />
      <p className="px-1 text-[12px] leading-snug text-[color:var(--cl-muted-foreground)]">{copy.internalHint}</p>
    </Section>
  )
}
