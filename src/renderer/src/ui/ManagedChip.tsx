export const managedChipCls =
  'inline-flex items-center gap-1 rounded-full border border-[var(--cl-primary)]/30 bg-[var(--cl-primary-soft)] px-1.5 py-0 text-[11px] font-medium text-[color:var(--color-accent-text)]'

/** The same words under or above a control whose lock the caller already knows. */
export function ManagedNote({ locked }: { locked: boolean }): JSX.Element | null {
  return locked ? <span className={managedChipCls + ' w-fit'}>Managed by your organization</span> : null
}

export function ManagedChip({ keys, k }: { keys: string[]; k: string }): JSX.Element | null {
  return keys.includes(k) ? <span className={managedChipCls}>Managed by your organization</span> : null
}
