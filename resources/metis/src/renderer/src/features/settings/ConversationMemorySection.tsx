/**
 * ConversationMemorySection.tsx — Settings › Privacy › Conversation memory (moved verbatim out of SettingsRoot.tsx).
 * Outside the MVP scope (mvp-scope.ts), so it shows nothing while SHOW_BEYOND_MVP is off.
 */
import { MessageSquare } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { SHOW_BEYOND_MVP } from './mvp-scope'
import { UserMemorySection } from './UserMemorySection'

export function ConversationMemorySection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element | null {
  if (!SHOW_BEYOND_MVP) return null
  return (
    <Section title="Conversation memory" icon={MessageSquare}>
      <ToggleRow
        label="Carry context into follow-up questions"
        on={settings.askFollowUpMemory}
        onChange={(v) => patch({ askFollowUpMemory: v })}
        disabled={settings.managedKeys.includes('askFollowUpMemory')}
      >
        <div className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
          Off by default. Follow-ups can refer back to recent answers and expire after 10 idle minutes. During a live
          meeting, the meeting context is always kept.
        </div>
      </ToggleRow>
      <UserMemorySection />
    </Section>
  )
}
