import { Radio } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { COACH_INTENSITIES } from '@shared/live-coach/types'
import { ManagedChip } from '../../ui/ManagedChip'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'

export function LiveCoachSection({
  settings,
  patch,
  orgCoachingOff
}: {
  settings: PublicSettings
  patch(p: Partial<PublicSettings>): void
  orgCoachingOff: boolean
}): JSX.Element {
  const copy = LIVE_COACH_COPY.settings
  const toggleLocked = orgCoachingOff || settings.managedKeys.includes('liveCoach')
  const intensityLocked = orgCoachingOff || !settings.liveCoach || settings.managedKeys.includes('liveCoachIntensity')
  return (
    <Section title={copy.title} desc={copy.description} icon={Radio}>
      {orgCoachingOff && (
        <p className="px-1 pb-2 text-[12px] text-[color:var(--cl-muted-foreground)]">{LIVE_COACH_COPY.orgOff}</p>
      )}
      <ToggleRow
        label={copy.toggle}
        on={settings.liveCoach}
        onChange={(on) => patch({ liveCoach: on })}
        disabled={toggleLocked}
      />
      <fieldset disabled={intensityLocked} className="m-0 flex flex-col gap-1 border-0 px-1 py-2">
        <legend className="flex items-center gap-2 p-0 text-[13px] text-[color:var(--cl-foreground)]">
          {copy.intensityLabel} <ManagedChip keys={settings.managedKeys} k="liveCoachIntensity" />
        </legend>
        {COACH_INTENSITIES.map((level) => (
          <label
            key={level}
            className="no-drag flex items-start gap-2 py-1 text-[13px] text-[color:var(--cl-foreground)]"
          >
            <input
              type="radio"
              name="live-coach-intensity"
              value={level}
              checked={settings.liveCoachIntensity === level}
              disabled={intensityLocked}
              onChange={() => patch({ liveCoachIntensity: level })}
              className="no-drag cl-focus mt-0.5"
            />
            <span>{copy[level]}</span>
          </label>
        ))}
      </fieldset>
    </Section>
  )
}
