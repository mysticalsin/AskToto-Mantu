import { useId } from 'react'
import { ShieldCheck } from 'lucide-react'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'

/**
 * Settings, About (specs/006-settings-focus, D-5): the one switch that shows the settings IT uses to set Métis up
 * (licence keys, the Operator address, cloud speech and Microsoft ids, local tools). Development builds show them
 * already, so the switch is on and locked there.
 */
export function AdminSettingsToggle({
  on,
  devBuild,
  onChange
}: {
  on: boolean
  devBuild: boolean
  onChange: (on: boolean) => void
}): JSX.Element {
  const helpId = useId()
  return (
    <Section title="Administrator settings" icon={ShieldCheck}>
      <ToggleRow
        label="Show administrator settings"
        on={on || devBuild}
        onChange={onChange}
        disabled={devBuild}
        managedChip={false}
        describedBy={helpId}
      >
        <p id={helpId} className="m-0 mt-0.5 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
          {devBuild
            ? 'Always shown in development builds.'
            : 'Licence keys, the Operator address, cloud speech and Microsoft ids, and local tools. Your IT team uses these to set Métis up.'}
        </p>
      </ToggleRow>
    </Section>
  )
}
