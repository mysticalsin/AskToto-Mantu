/** Routines and suggestions in the Intelligence tab (G69). */
import { useState } from 'react'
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
  const [runs, setRuns] = useState(false)
  return (
    <>
      <Section title="Routines" chip={runs ? 'Runs while open' : undefined}>
        <RoutinesSection onRunsChange={setRuns} />
      </Section>
      <Section title="Suggestions" desc="Read-only. Nothing is sent or changed." notice="privacy">
        <SuggestionsSection settings={settings} patch={patch} />
      </Section>
    </>
  )
}
