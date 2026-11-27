/** Suggestions in the Intelligence tab. Routines are not offered. */
import type { PublicSettings } from '@shared/ipc'
import { Section } from '../../ui/Section'
import { SuggestionsSection } from '../suggestions/SuggestionsSection'

export function AutomationSections({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  return (
    <Section title="Suggestions" desc="Read-only. Nothing is sent or changed." notice="privacy">
      <SuggestionsSection settings={settings} patch={patch} />
    </Section>
  )
}
