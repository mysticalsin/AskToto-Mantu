import { Cpu } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import type { SpeakerProfileRow } from '@shared/speaker-identity-ipc'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'

type Voices = { kind: 'loading' } | { kind: 'ready'; profiles: SpeakerProfileRow[] } | { kind: 'unavailable' }
/** What the user is being asked to confirm: deleting one voice by name, or all of them. */
export type VoiceConfirm = { kind: 'one'; name: string } | { kind: 'all' } | null

/** Speaker identification. Its toggles lived inside the removed Local AI card; the feature is separate. Seam: the
 *  switches only, moved here unchanged; the saved voices list comes next. */
export function SpeakerVoicesSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  return (
    <Section title="Speaker identification" icon={Cpu}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <ToggleRow
            disabled={settings.managedKeys.includes('speakerId')}
            label="Speaker identification (beta)"
            desc="Label who's speaking in meetings using on-device voice recognition. Voice data never leaves this device."
            on={settings.speakerId.enabled}
            onChange={(v) => patch({ speakerId: { ...settings.speakerId, enabled: v } })}
          />
          {settings.speakerId.enabled && (
            <ToggleRow
              disabled={settings.managedKeys.includes('speakerId')}
              label="Save voiceprints"
              desc="Keep voiceprints on this device so Métis can name people in later meetings. Voiceprints saved by earlier versions are kept and still used."
              on={settings.speakerId.saveVoiceprints}
              onChange={(v) => patch({ speakerId: { ...settings.speakerId, saveVoiceprints: v } })}
            />
          )}
        </div>
      </div>
    </Section>
  )
}

/** Seam: the saved voices list has no rows yet. */
export function SpeakerVoicesList(_props: {
  voices: Voices
  confirm: VoiceConfirm
  onAskDelete: (name: string) => void
  onAskForgetAll: () => void
  onCancel: () => void
  onDelete: (name: string) => void
  onForgetAll: () => void
}): JSX.Element {
  return <div />
}
