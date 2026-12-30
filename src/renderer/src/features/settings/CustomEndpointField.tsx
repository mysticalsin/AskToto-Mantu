/**
 * CustomEndpointField.tsx — the Custom provider's endpoint, validated inline (Apple HIG, Settings: invalid input is
 * explained next to the field, never by an alert, and the last valid value stays in use).
 *
 * Typing never shows an error; leaving the field (or pressing Return) checks it. A valid address saves at once,
 * with no Save button, and a refused or failed save is reported in the same place. With a saved key, a new address
 * waits for a confirmation, because saving it removes the key.
 */
import { useEffect, useId, useState } from 'react'
import { customEndpointError } from '@shared/custom-endpoint'
import type { PublicSettings } from '@shared/ipc'
import { patchSettingsChecked } from '../../lib/settings-patch-result'
import { ctl } from '../../ui/ctl'
import { ManagedNote } from '../../ui/ManagedChip'

const choiceBtn =
  'no-drag cl-focus rounded-[8px] border border-[var(--cl-border)] bg-white/[0.03] px-2.5 py-1 font-medium ' +
  'text-[color:var(--cl-foreground)] hover:bg-white/[0.07]'

export function CustomEndpointField({
  value,
  required,
  disabled,
  hasKey,
  patch,
  onSaved
}: {
  value: string
  required: boolean
  disabled: boolean
  /** A key is saved for this address: main removes it when the address changes, so the field asks first. */
  hasKey?: boolean
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings> | void
  /** Called once a new address is stored. */
  onSaved?: (url: string) => void
}): JSX.Element {
  const inputId = useId()
  const errorId = useId()
  const [draft, setDraft] = useState(value)
  const [error, setError] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  // A value changed elsewhere (another window, managed policy) replaces the draft.
  useEffect(() => setDraft(value), [value])

  const commit = async (confirmed = false): Promise<void> => {
    const next = draft.trim()
    const invalid = customEndpointError(next, { required })
    if (invalid) {
      setError(invalid)
      return
    }
    setError(null)
    setAsking(!!hasKey && next !== value && !confirmed)
    if (next === value || (hasKey && !confirmed)) return
    const result = await patchSettingsChecked(patch, { customBaseUrl: next })
    if (result.ok) onSaved?.(next)
    else setError(result.message)
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <label htmlFor={inputId} className="sr-only">
        Custom endpoint URL
      </label>
      <input
        id={inputId}
        type="url"
        value={draft}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
        placeholder="https://your-endpoint/v1"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(e) => {
          setDraft(e.target.value)
          if (error) setError(null)
          setAsking(false)
        }}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void commit()
        }}
        className={['min-w-0 flex-1', ctl, disabled ? 'opacity-60' : ''].join(' ')}
      />
      <ManagedNote locked={disabled} />
      {asking && (
        <div role="alert" className="flex flex-wrap items-center gap-1.5 text-[11px] leading-snug">
          <p className="m-0 w-full text-[color:var(--cl-foreground)]">
            Changing the address removes the saved key, because a key is never sent to a new address.
          </p>
          <button type="button" className={choiceBtn} onClick={() => void commit(true)}>
            Save address and remove key
          </button>
          <button
            type="button"
            className={choiceBtn}
            onClick={() => {
              setDraft(value)
              setAsking(false)
            }}
          >
            Cancel
          </button>
        </div>
      )}
      {error && (
        <p id={errorId} role="alert" className="m-0 text-[11px] leading-snug text-[color:var(--cl-destructive)]">
          {error}
        </p>
      )}
    </div>
  )
}
