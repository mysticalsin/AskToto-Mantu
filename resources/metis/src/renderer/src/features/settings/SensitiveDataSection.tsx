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
  return (
    <Section
      title="Sensitive data"
      desc="Keep secrets out of what's sent to AI providers."
      notice="privacy"
      icon={Lock}
    >
      <ToggleRow
        label="Redact secrets before sending to AI"
        desc="Strips card numbers, keys and ID numbers from text sent to a cloud model. Your questions and the saved transcript stay as they are."
        on={settings.redactSensitive}
        onChange={(v) => patch({ redactSensitive: v })}
        disabled={settings.managedKeys.includes('redactSensitive')}
      >
        <div className="mt-1.5 text-[11px] leading-snug text-[color:var(--color-danger)]">
          Screenshots are not scrubbed. Turn on Private View if you do not want a screen sent.
        </div>
      </ToggleRow>
    </Section>
  )
}
