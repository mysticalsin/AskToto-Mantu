/**
 * OperatorUrlField.tsx — the Operator URL, validated when you leave the field (Apple HIG, Settings: invalid input is
 * explained next to the field, never by an alert, and the last valid value stays in use).
 *
 * The settings schema accepts only an empty value or an https:// address, so saving on every keystroke dropped
 * every partial value and the field could not be typed into. Typing never shows an error and never writes; leaving
 * the field (or pressing Return) checks it, and a valid address saves at once.
 */
import { useEffect, useId, useState } from 'react'
import { DEFAULT_OPERATOR_URL, embeddedOperatorUrl } from '@shared/operator'
import type { PublicSettings } from '@shared/ipc'
import { patchSettingsChecked } from '../../lib/settings-patch-result'
import { ctl } from '../../ui/ctl'
import { ManagedNote } from '../../ui/ManagedChip'

export const OPERATOR_URL_INVALID = 'Enter an https:// address, or leave it empty.'

/**
 * What to say before the licence warning. A saved address is not described as empty.
 * The empty-address sentence is only for a blank value that was not explicitly cleared.
 */
function effectiveDefaultOperatorUrl(): string {
  return DEFAULT_OPERATOR_URL || embeddedOperatorUrl()
}

function operatorUrlHelpKind(value: string, notConfigured: boolean): 'saved' | 'cleared' | 'default' | 'empty' {
  if (value.trim() !== '') return 'saved'
  if (notConfigured) return 'cleared'
  if (effectiveDefaultOperatorUrl()) return 'default'
  return 'empty'
}

/** Why `url` cannot be saved as the Operator URL, or null when it can. Empty means "use the default". */
export function operatorUrlError(url: string): string | null {
  const value = url.trim()
  if (value === '') return null
  if (!/^https:\/\//i.test(value)) return OPERATOR_URL_INVALID
  try {
    return new URL(value).hostname ? null : OPERATOR_URL_INVALID
  } catch {
    return OPERATOR_URL_INVALID
  }
}

export function OperatorUrlField({
  value,
  disabled,
  notConfigured = false,
  patch
}: {
  value: string
  disabled: boolean
  /** True only when the address was explicitly cleared. A fresh install leaves this false. */
  notConfigured?: boolean
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings> | void
}): JSX.Element {
  const inputId = useId()
  const errorId = useId()
  const helpId = useId()
  const [draft, setDraft] = useState(value)
  const [error, setError] = useState<string | null>(null)
  // A value changed elsewhere (another window, managed policy) replaces the draft.
  useEffect(() => setDraft(value), [value])

  const helpKind = operatorUrlHelpKind(value, notConfigured)

  const commit = async (): Promise<void> => {
    const next = draft.trim()
    const invalid = operatorUrlError(next)
    if (invalid) {
      setError(invalid)
      return
    }
    setError(null)
    if (next === value) return
    const result = await patchSettingsChecked(patch, { operatorUrl: next })
    if (!result.ok) setError(result.message)
  }

  return (
    <div className="flex flex-col gap-1 px-1 py-2">
      <label htmlFor={inputId} className="text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
        Operator URL
      </label>
      <ManagedNote locked={disabled} />
      <input
        id={inputId}
        value={draft}
        spellCheck={false}
        autoComplete="off"
        placeholder={effectiveDefaultOperatorUrl() || 'https://operator.example'}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : helpId}
        onChange={(e) => {
          setDraft(e.target.value)
          if (error) setError(null)
        }}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void commit()
        }}
        className={`${ctl} w-full`}
      />
      {error && (
        <p id={errorId} role="alert" className="m-0 text-[11px] leading-snug text-[color:var(--cl-destructive)]">
          {error}
        </p>
      )}
      {notConfigured && value.trim() === '' && (
        <p role="status" className="m-0 text-[11px] font-medium text-[color:var(--cl-foreground)]">
          Not configured: no Operator is connected, so nothing is reported.
        </p>
      )}
      <span id={helpId} className="text-[11px] text-[color:var(--cl-muted-foreground)]">
        {helpKind === 'cleared' && 'Cleared by IT: no Operator is used. '}
        {helpKind === 'default' && <>Leave empty to use {effectiveDefaultOperatorUrl()}. </>}
        {helpKind === 'empty' && 'Empty until an administrator sets an https:// Operator address. '}
        Changing this address disconnects your licence; activate it again for the new service. Only change it when
        instructed by your administrator.
      </span>
    </div>
  )
}
