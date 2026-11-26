import { Mic } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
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
    'Métis keeps the audio on this device, encrypted, while the meeting runs, then re-reads it more carefully once you stop and deletes it as soon as that is done, and always within 24 hours, or the next time Métis opens after an unexpected close. It is never uploaded and never part of an export. It is also deleted if you delete the meeting or erase your data. Turn this off and no audio is written; the live transcript stays as it was.'
} as const

export function MeetingAudioSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch(p: Partial<PublicSettings>): void
}): JSX.Element {
  return (
    <Section title={MEETING_AUDIO_COPY.title} desc={MEETING_AUDIO_COPY.desc} notice="privacy" icon={Mic}>
      <ToggleRow
        label={MEETING_AUDIO_COPY.toggle}
        on={settings.keepMeetingAudioForCarefulPass}
        onChange={(on) => patch({ keepMeetingAudioForCarefulPass: on })}
        disabled={settings.managedKeys.includes('keepMeetingAudioForCarefulPass')}
      >
        <div className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">{MEETING_AUDIO_COPY.detail}</div>
      </ToggleRow>
    </Section>
  )
}
