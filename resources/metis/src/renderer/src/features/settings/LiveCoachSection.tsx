import type { ComponentProps } from 'react'
import { Radio } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY, coachSettingsDescription } from '@shared/live-coach/copy'
import { liveCoachSwitchIntent, shownLiveCoachOn } from '@shared/live-coach/coach-dock-rest'
import { COACH_INTENSITIES } from '@shared/live-coach/types'
import { ManagedChip } from '../../ui/ManagedChip'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'

const ACCEPT_BUTTON =
  'no-drag cl-focus inline-flex min-w-24 shrink-0 items-center justify-center rounded-full ' +
  'bg-[var(--cl-primary)] px-4 py-1.5 text-[13px] font-medium text-white hover:opacity-90'
const REFUSE_BUTTON =
  'no-drag cl-focus inline-flex min-w-24 shrink-0 items-center justify-center rounded-full border ' +
  'border-[color:var(--cl-border)] px-4 py-1.5 text-[13px] font-medium text-[color:var(--cl-foreground)] ' +
  'hover:bg-[color:var(--cl-muted)]'

export function LiveCoachSection({
  settings,
  patch,
  orgCoachingOff,
  asking = false,
  onAsk,
  onAnswer,
  audioDevices = null
}: {
  settings: PublicSettings
  patch(p: Partial<PublicSettings>): void
  orgCoachingOff: boolean
  /** Turning the coach on asks first: while true the gate shows, the switch stays off, and nothing runs. */
  asking?: boolean
  onAsk?(): void
  onAnswer?(accepted: boolean): void
  /** Null until the device list is read. Zero inputs and zero outputs means this computer cannot hear a call. */
  audioDevices?: { input: number; output: number } | null
}): JSX.Element {
  const copy = LIVE_COACH_COPY.settings
  const gate = LIVE_COACH_COPY.consent
  const noAudio = audioDevices != null && audioDevices.input === 0 && audioDevices.output === 0
  const managed = settings.managedKeys.includes('liveCoach')
  const desc = settings.liveCoach ? copy.descriptionOn : copy.description
  // Section on this base still shows desc. notice keeps the consent sentence when unmarked text is hidden.
  const section = {
    title: copy.title,
    desc: noAudio ? coachSettingsDescription(settings.liveCoach, audioDevices) : desc,
    icon: Radio,
    notice: 'consent' as const
  }
  const intensityLocked =
    orgCoachingOff || noAudio || !settings.liveCoach || asking || settings.managedKeys.includes('liveCoachIntensity')
  const showConsent = asking && !settings.liveCoach && !orgCoachingOff && !managed && !noAudio
  return (
    <Section {...(section as unknown as ComponentProps<typeof Section>)}>
      {orgCoachingOff && (
        <p className="px-1 pb-2 text-[12px] text-[color:var(--cl-muted-foreground)]">{LIVE_COACH_COPY.orgOff}</p>
      )}
      <ToggleRow
        label={copy.toggle}
        on={shownLiveCoachOn(settings.liveCoach, noAudio)}
        onChange={(on) => {
          // The dock uses this same decision. No devices do not write. On asks first. Off clears the switch.
          const intent = liveCoachSwitchIntent(on, { noAudio, asking, saved: settings.liveCoach })
          if (intent === 'stay') return
          if (intent === 'ask') {
            if (onAsk) onAsk()
            else patch({ liveCoach: true })
            return
          }
          onAnswer?.(false)
          if (settings.liveCoach) patch({ liveCoach: false })
        }}
        disabled={orgCoachingOff || managed || noAudio}
        managedChip={managed}
      />
      {showConsent && (
        <div role="group" aria-label={copy.title} data-coach-consent className="flex flex-col gap-2 px-1 py-2">
          <p className="m-0 text-[13px] text-[color:var(--cl-foreground)]">{gate.settingsText}</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => onAnswer?.(true)} className={ACCEPT_BUTTON}>
              {gate.accept}
            </button>
            <button type="button" onClick={() => onAnswer?.(false)} className={REFUSE_BUTTON}>
              {gate.refuse}
            </button>
          </div>
        </div>
      )}
      {!noAudio && (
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
      )}
    </Section>
  )
}
