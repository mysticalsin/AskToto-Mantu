const PANEL_FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

export function focusFirstControl(root: HTMLElement | null): void {
  if (!root) return
  const nodes = root.querySelectorAll<HTMLElement>(PANEL_FOCUSABLE)
  for (const node of nodes) {
    const hidden = node.getAttribute('aria-hidden') === 'true' || node.getAttribute('aria-disabled') === 'true'
    // Fold and Lock are header controls. Keyboard open still lands on the first coach control.
    if (node.hasAttribute('data-coach-fold') || node.hasAttribute('data-coach-lock')) continue
    if (hidden || node.hasAttribute('disabled') || node.hasAttribute('hidden')) continue
    node.focus()
    return
  }
  root.focus()
}

export function isCoachTab(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.getAttribute('data-coach-affordance') === 'right'
}

/** Notes of builds before they belonged to a meeting: whose they were is unknown, so they are removed. */
export function dropOldScratchpadNotes(): void {
  try {
    window.localStorage?.removeItem('metis.coach.scratchpad')
  } catch {
    // Storage that cannot be reached holds nothing anyone reads.
  }
}

export const toolSwitchClass = (active: boolean): string =>
  `no-drag cl-focus inline-flex w-full items-center justify-center gap-1.5 rounded-[10px] border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors ${
    active
      ? 'border-[var(--color-re-chip-border)] bg-[var(--color-re-active-fill)] text-[color:var(--color-ink)]'
      : 'border-[var(--color-hair)] bg-[var(--color-chip-wash)] text-[color:var(--color-ink-2)] hover:text-[color:var(--color-ink)]'
  }`
