import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'

const copy = LIVE_COACH_COPY.recapSettings

/** The internal-meeting hint. An empty domain cannot mark a meeting internal. */
export function internalRecapHint(domain: string | null | undefined): string {
  if (!domain?.trim()) {
    return 'Off until you turn it on. There is no allowed email domain yet, so a meeting is not marked internal.'
  }
  return copy.internalHint
}

/** The external-meeting hint. Without Microsoft sign-in the calendar cannot be read, so the reminder waits. */
export function externalRecapHint(calendarReady: boolean | null): string {
  if (calendarReady !== false) return copy.externalHint
  return (
    'On by default. It can show five minutes before an external meeting once Microsoft sign-in can read your calendar. ' +
    'Outside means an attendee domain is not the allowed email domain in Settings → Meetings. ' +
    'If that domain is empty, a meeting is treated as external until you save a domain there.'
  )
}

/**
 * Settings → Coach: whether the five-minute recap appears.
 * External is on until turned off. Internal is off until turned on.
 * The company domain is the allowed email domain in Settings → Meetings. This section does not change Live coach.
 */
export function PreMeetingRecapSection({
  settings,
  patch,
  calendarReady = null
}: {
  settings: PublicSettings
  patch(p: Partial<PublicSettings>): void
  /** True when Microsoft sign-in can read the calendar. Null until that is known. */
  calendarReady?: boolean | null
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
      <p className="px-1 pb-2 text-[12px] leading-snug text-[color:var(--cl-muted-foreground)]">
        {externalRecapHint(calendarReady)}
      </p>
      <ToggleRow
        label={copy.internal}
        on={settings.preMeetingRecapInternal}
        disabled={internalLocked}
        onChange={(on) => patch({ preMeetingRecapInternal: on })}
      />
      <p className="px-1 text-[12px] leading-snug text-[color:var(--cl-muted-foreground)]">
        {internalRecapHint(settings.azureAllowedDomain)}
      </p>
    </Section>
  )
}
