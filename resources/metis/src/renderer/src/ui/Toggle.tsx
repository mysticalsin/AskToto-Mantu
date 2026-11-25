import { useId, type ReactNode } from 'react'
import { Info, type LucideIcon } from 'lucide-react'
import { FieldHint } from '../components/ui'
import { managedChipCls } from './ManagedChip'

export function Toggle({
  id,
  on,
  onChange,
  label,
  ariaLabel,
  disabled = false,
  describedBy
}: {
  id?: string
  on: boolean
  onChange: (v: boolean) => void
  label: string
  /** Spoken name when it should say more than the visible label. */
  ariaLabel?: string
  disabled?: boolean
  /** Id of a hint or error about this switch (for example, why the OS refused it). */
  describedBy?: string
}): JSX.Element {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={ariaLabel ?? label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={(e) => {
        if (disabled) return
        e.stopPropagation()
        onChange(!on)
      }}
      className={[
        'no-drag cl-focus relative h-[24px] w-[42px] shrink-0 rounded-full transition-colors duration-[var(--duration-hover)]',
        on ? 'bg-[var(--cl-primary)]' : 'bg-white/15',
        disabled ? 'opacity-50 cursor-not-allowed' : ''
      ].join(' ')}
    >
      <span
        className={[
          // Slides on transform (compositor), not `left` (layout): same 18px travel, same 150ms.
          'absolute left-[2px] top-[2px] h-[20px] w-[20px] rounded-full bg-white transition-transform duration-[var(--duration-hover)]',
          on ? 'translate-x-[18px]' : 'translate-x-0'
        ].join(' ')}
      />
    </button>
  )
}

export function ToggleRow({
  label,
  desc,
  on,
  onChange,
  children,
  disabled = false,
  icon: Icon,
  describedBy,
  managedChip = disabled,
  ariaLabel
}: {
  label: string
  desc?: string
  on: boolean
  onChange: (v: boolean) => void
  children?: ReactNode
  disabled?: boolean
  icon?: LucideIcon
  describedBy?: string
  /** Show "Managed by your organization". Defaults to `disabled`; pass false for a row that is dimmed for another reason. */
  managedChip?: boolean
  /** Spoken name of the switch when the visible label is shared by several rows. */
  ariaLabel?: string
}): JSX.Element {
  const id = useId()
  const toggleId = `${id}-toggle`
  return (
    <label
      htmlFor={toggleId}
      className={[
        'no-drag flex w-full items-center justify-between gap-3 rounded-[var(--cl-radius)] px-1 py-2 text-left',
        disabled ? 'cursor-default' : 'cursor-pointer'
      ].join(' ')}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[13px] text-[color:var(--cl-foreground)]">
          {Icon && <Icon size={14} className="shrink-0 text-[color:var(--cl-muted-foreground)]" />}
          {label}
          {desc && (
            <FieldHint text={desc}>
              <Info
                size={12}
                className="shrink-0 text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]"
              />
            </FieldHint>
          )}
          {managedChip && <span className={managedChipCls}>Managed by your organization</span>}
        </div>
        {children}
      </div>
      <Toggle id={toggleId} on={on} onChange={onChange} label={label} ariaLabel={ariaLabel} disabled={disabled} describedBy={describedBy} />
    </label>
  )
}
