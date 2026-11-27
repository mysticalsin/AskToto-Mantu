/**
 * SensitiveDataSection.tsx — Settings › Privacy › Sensitive data (moved verbatim out of SettingsRoot.tsx).
 */
import { Lock } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'

export function SensitiveDataSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings> | void
}): JSX.Element {
  const anyConnected =
    settings.providerReady ||
    Object.values(settings.cliConnected ?? {}).some(Boolean) ||
    Object.values(settings.hasKeys ?? {}).some(Boolean)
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
        Sensitive topics (health, legal, financial) are not flagged. Everything spoken is transcribed the same way.
        The saved transcript is not filtered by topic.
      </p>
      <ToggleRow
        label="Redact secrets before sending to AI"
        desc={
          anyConnected
            ? 'Strips card numbers, keys and ID numbers from text sent to a cloud model. Your questions and the saved transcript stay as they are.'
            : 'No AI is connected, so nothing is sent yet. When one is, this strips card numbers, keys and ID numbers from text sent to it. Your questions and the saved transcript stay as they are.'
        }
        on={settings.redactSensitive}
        onChange={(v) => patch({ redactSensitive: v })}
        disabled={settings.managedKeys.includes('redactSensitive')}
      >
        <div className="mt-1.5 text-[11px] leading-snug text-[color:var(--color-danger)]">
          {anyConnected
            ? 'Screenshots are not scrubbed. Turn on Private View if you do not want a screen sent.'
            : 'Screenshots are not scrubbed. Once an AI is connected, turn on Private View if you do not want a screen sent.'}
        </div>
      </ToggleRow>
    </Section>
  )
}
