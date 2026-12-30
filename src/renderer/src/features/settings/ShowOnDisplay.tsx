import { useEffect, useState } from 'react'
import type { DisplayChoices, DisplayPref } from '@shared/display-target'
import { ctl } from '../../ui/ctl'
import { ManagedNote } from '../../ui/ManagedChip'
import { totoMembers } from '../../components/voice/use-bridge-state'

const POINTER = 'pointer'

type ListDisplays = () => Promise<DisplayChoices | null>

/** The "Show Métis on" picker: the screen the mouse is on (default) or one of the connected displays, named as the OS names them. */
export function ShowOnDisplay(props: {
  value: DisplayPref | null
  locked: boolean
  onChange: (next: DisplayPref | null) => void
}): React.JSX.Element {
  const [choices, setChoices] = useState<DisplayChoices | null>(null)
  const load = (): void => {
    const list = totoMembers().listDisplays as ListDisplays | undefined
    if (typeof list === 'function') void list().then(setChoices)
  }
  useEffect(() => {
    load()
    // Monitors come and go while Settings is open; look again whenever the window regains focus.
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [])
  const options = choices?.options ?? []
  const saved = props.value
  const missing = saved !== null && !options.some((o) => o.id === saved.id)
  return (
    <>
      <label
        htmlFor="show-metis-on"
        className="mt-3 mb-1 block text-[12px] font-medium text-[color:var(--cl-foreground)]"
      >
        Show Métis on
      </label>
      <ManagedNote locked={props.locked} />
      <select
        id="show-metis-on"
        aria-label="Show Métis on"
        className={'w-full ' + ctl}
        disabled={props.locked}
        value={saved === null ? POINTER : String(saved.id)}
        onFocus={load}
        onChange={(e) => {
          const picked = options.find((o) => String(o.id) === e.target.value)
          props.onChange(picked ? picked.pref : null)
        }}
      >
        <option value={POINTER}>Whichever screen my mouse is on</option>
        {options.map((o) => (
          <option key={o.id} value={String(o.id)}>
            {o.name} ({o.detail})
          </option>
        ))}
        {missing && saved ? (
          <option value={String(saved.id)}>{saved.label || 'Saved display'} (not connected)</option>
        ) : null}
      </select>
      {saved === null && !choices?.fallback ? (
        <p className="mt-1 mb-0 text-[11px] text-[color:var(--cl-muted-foreground)]">
          {/* A choice locked by the organisation is not one to ask for. */}
          {props.locked
            ? 'Métis follows your mouse from one screen to another.'
            : 'Métis follows your mouse from one screen to another. Pick a screen to keep it there.'}
        </p>
      ) : null}
      {choices?.fallback ? (
        <p className="mt-1 mb-0 text-[11px] text-[color:var(--cl-muted-foreground)]">
          That display is not connected, so Métis is on the one your pointer is on. It moves back when the display
          returns.
        </p>
      ) : null}
    </>
  )
}
