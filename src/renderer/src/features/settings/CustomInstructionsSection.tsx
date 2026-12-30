import { AlignLeft } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { Section } from '../../ui/Section'
import { LazyTextarea } from '../../ui/LazyText'
import { ctl } from '../../ui/ctl'
import { ManagedChip } from '../../ui/ManagedChip'
import { hasCustomInstructions, useAdminSettings } from './settings-visibility'

/**
 * Custom instructions, put in front of every prompt (AI Models). Administrator-only unless someone already wrote one,
 * so an existing instruction never becomes invisible (specs/006-settings-focus).
 */
export function CustomInstructionsSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => unknown
}): JSX.Element | null {
  const admin = useAdminSettings()
  if (!admin && !hasCustomInstructions(settings.systemPrompt)) return null
  return (
    <Section title="Custom instructions" icon={AlignLeft}>
      <ManagedChip keys={settings.managedKeys} k="systemPrompt" />
      <LazyTextarea
        value={settings.systemPrompt}
        onCommit={(v) => patch({ systemPrompt: v })}
        disabled={settings.managedKeys.includes('systemPrompt')}
        rows={3}
        spellCheck={false}
        placeholder="Blank uses the defaults"
        className={'w-full resize-y ' + ctl}
      />
    </Section>
  )
}
