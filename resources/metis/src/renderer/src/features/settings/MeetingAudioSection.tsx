import { Mic } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { useAudioDeviceCounts } from '../../components/CaptureRightRow'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'

/**
 * Settings › Privacy › Meeting audio. The owner decision behind the careful pass: audio is kept only on this device, only
 * until the transcript has been re-read after Stop, and never leaves it. On by default; off means no audio is written.
 */
export const MEETING_AUDIO_COPY = {
  title: 'Meeting audio',
  desc: 'Keeps a short-lived copy of the meeting audio so the transcript can be improved after you stop.',
  toggle: 'Keep meeting audio briefly to improve the transcript',
  detail:
    'On this device only, encrypted. Deleted when the improved transcript is ready, within 24 hours, or if you delete the meeting or erase your data. Never uploaded. Turn it off and no audio is saved. The live transcript stays.'
} as const

export function MeetingAudioSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch(p: Partial<PublicSettings>): void
}): JSX.Element {
  const devices = useAudioDeviceCounts()
  const noAudio = devices != null && devices.input === 0 && devices.output === 0
  const desc =
    devices == null
      ? 'Checking whether a microphone or speaker is connected.'
      : noAudio
        ? 'No microphone or speaker was found, so no meeting audio can be kept.'
        : MEETING_AUDIO_COPY.desc
  return (
    <Section title={MEETING_AUDIO_COPY.title} desc={desc} notice="privacy" icon={Mic}>
      {devices == null || noAudio ? null : (
      <ToggleRow
        label={MEETING_AUDIO_COPY.toggle}
        on={settings.keepMeetingAudioForCarefulPass}
        onChange={(on) => patch({ keepMeetingAudioForCarefulPass: on })}
        disabled={settings.managedKeys.includes('keepMeetingAudioForCarefulPass')}
        managedChip={settings.managedKeys.includes('keepMeetingAudioForCarefulPass')}
      >
        <div className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
          {MEETING_AUDIO_COPY.detail}
        </div>
      </ToggleRow>
      )}
    </Section>
  )
}
