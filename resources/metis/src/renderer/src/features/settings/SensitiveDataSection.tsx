/**
 * SensitiveDataSection.tsx — Settings › Privacy › Sensitive data (moved verbatim out of SettingsRoot.tsx).
 */
import { Lock } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { useAudioDeviceCounts } from '../../components/CaptureRightRow'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'

/** Topic filtering. With nothing to hear, it does not say speech is transcribed or a transcript is saved. */
export function sensitiveTopicsNote(noAudio: boolean | null = false): string {
  if (noAudio == null) return 'Checking whether a microphone or speaker is connected.'
  if (noAudio) {
    return 'Sensitive topics (health, legal, financial) are not flagged. No microphone or speaker was found, so there is no transcript to filter.'
  }
  return 'Sensitive topics (health, legal, financial) are not flagged. Everything spoken is transcribed the same way. The saved transcript is not filtered by topic.'
}

/** Secret redaction. With nothing saved, it does not say a transcript stays as it is. */
export function redactSecretsDesc(connected: boolean, noAudio: boolean | null): string {
  const later =
    'When one is, this strips card numbers, keys and ID numbers from text sent to it.'
  if (noAudio == null) {
    return 'Checking whether a microphone or speaker is connected. This can strip card numbers, keys and ID numbers from text sent to an AI.'
  }
  if (!connected && noAudio) return `No AI is connected, so nothing is sent yet. ${later}`
  if (!connected) {
    return `No AI is connected, so nothing is sent yet. ${later} Your questions and the saved transcript stay as they are.`
  }
  if (noAudio) {
    return 'Strips card numbers, keys and ID numbers from text sent to a cloud model. There is no saved transcript to leave unchanged.'
  }
  return 'Strips card numbers, keys and ID numbers from text sent to a cloud model. Your questions and the saved transcript stay as they are.'
}

/** A picture is only mentioned when this computer can take one. A missing reader has no picture to keep or send. */
export function screenPictureNote(connected: boolean, readerOff = false): string | null {
  if (readerOff) return null
  if (connected) {
    return 'The picture stays on this computer. Only the words read from it can be sent. Private View stops the read.'
  }
  return 'The picture stays on this computer and is not sent. Private View stops the read.'
}

export function SensitiveDataSection({
  settings,
  patch,
  readerOff = false
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings> | void
  /** This computer has no on-device screen reader, so there is no picture. */
  readerOff?: boolean
}): JSX.Element {
  const anyConnected =
    settings.providerReady ||
    Object.values(settings.cliConnected ?? {}).some(Boolean) ||
    Object.values(settings.hasKeys ?? {}).some(Boolean)
  const picture = screenPictureNote(!!anyConnected, readerOff)
  const audioDevices = useAudioDeviceCounts()
  const noAudio: boolean | null =
    audioDevices == null ? null : audioDevices.input === 0 && audioDevices.output === 0
  return (
    <Section
      title="Sensitive data"
      desc={
        anyConnected
          ? "Keep secrets out of what's sent to AI providers."
          : 'Nothing is sent until an AI is connected.'
      }
      notice="privacy"
      icon={Lock}
    >
      <p className="mb-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
        {sensitiveTopicsNote(noAudio)}
      </p>
      <ToggleRow
        label="Redact secrets before sending to AI"
        desc={redactSecretsDesc(!!anyConnected, noAudio)}
        on={settings.redactSensitive}
        onChange={(v) => patch({ redactSensitive: v })}
        disabled={settings.managedKeys.includes('redactSensitive')}
      >
        {picture ? (
          <div className="mt-1.5 text-[11px] leading-snug text-[color:var(--color-danger)]">{picture}</div>
        ) : null}
      </ToggleRow>
    </Section>
  )
}
