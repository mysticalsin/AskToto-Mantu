/** Routines and suggestions in the Intelligence tab (G69). */
import type { PublicSettings } from '@shared/ipc'
import { Section } from '../../ui/Section'
import { RoutinesSection } from '../routines/RoutinesSection'
import { SuggestionsSection } from '../suggestions/SuggestionsSection'

export function AutomationSections({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  return (
    <>
      <Section title="Routines" chip="Runs while open">
        <RoutinesSection />
      </Section>
      <Section title="Suggestions" desc="Read-only. Nothing is sent or changed." notice="privacy">
        <SuggestionsSection settings={settings} patch={patch} />
      </Section>
    </>
  )
}
