import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Tag } from 'lucide-react'
import { callTypeName, callTypeText, CALL_SOURCE_LABEL } from '@shared/call-type-catalog'
import type { CallTypeListItem } from '@shared/call-type-ipc'
import { changeCallType, dismissCallTypeUndo, undoCallType, useCallTypes } from './call-type-store'
import { currentValue, menuGroups, menuKey } from '@shared/call-type-menu'

const MENU_WIDTH = 232
const UNDO_VISIBLE_MS = 12000

/** "Marked as Personal. Restore previous type": a polite status with one action, shown while the offer is open. */
export function CallTypeUndoToast({ file }: { file: string }): JSX.Element | null {
  const { undo } = useCallTypes()
  const active = undo?.file === file
  useEffect(() => {
    if (!active) return
    const t = setTimeout(dismissCallTypeUndo, UNDO_VISIBLE_MS)
    return () => clearTimeout(t)
  }, [active])
  if (!active || !undo) return null
  return createPortal(
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 left-1/2 z-[70] flex -translate-x-1/2 items-center gap-3 rounded-xl border border-[var(--color-hair-soft)] bg-[var(--glass-fill-strong)] px-3 py-2 text-[12px] text-[color:var(--color-ink-2)] shadow-xl backdrop-blur-xl"
    >
      <span>Marked as Personal. Nothing from this meeting is kept.</span>
      <button
        type="button"
        onClick={() => void undoCallType()}
        className="no-drag focus-ring rounded-lg px-2 py-0.5 font-medium text-[color:var(--color-accent-text)] hover:bg-white/[0.08]"
      >
        Restore previous type
      </button>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={dismissCallTypeUndo}
        className="no-drag focus-ring rounded-lg px-1 text-[color:var(--color-ink-3)] hover:text-[color:var(--color-ink)]"
      >
        ×
      </button>
    </div>,
    document.body
  )
}
const GROUPS = menuGroups()

/** The words on the chip, the tooltip and the accessible name. One place, so the three never drift apart. */
export function callTypeChipText(
  item: CallTypeListItem,
  error?: string
): { label: string; title: string; name: string } {
  if (error) return { label: 'Not saved', title: error, name: `Call type not saved. ${error}` }
  if (item.needsClassification || item.category === 'unknown') {
    const title = 'Nothing is stored from this meeting until you choose a call type.'
    return { label: 'Needs a call type', title, name: `Needs a call type. ${title} Choose one.` }
  }
  const full = callTypeText(item)
  return { label: callTypeName(item), title: `${full}. Change call type`, name: `Call type: ${full}. Change call type` }
}

/**
 * The call-type chip of one meeting and its menu of categories and subtypes. Renders nothing for a meeting the brain
 * has not seen. Opens a keyboard-operable menu (arrows, Home/End, Escape returns focus); choosing an item re-routes
 * the meeting's derived data through main, which validates the label again.
 */
export function CallTypeControl({ file, tabIndex }: { file: string; tabIndex?: number }): JSX.Element | null {
  const { map, busy, errors, notes } = useCallTypes()
  const item = map[file]
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number } | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const menuId = useId()

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus) trigger.current?.focus()
  }, [])
  const items = (): HTMLButtonElement[] =>
    Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [])

  useLayoutEffect(() => {
    if (!open || !trigger.current) return
    const r = trigger.current.getBoundingClientRect()
    const left = Math.max(8, Math.min(r.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8))
    setPos(
      r.bottom + 340 > window.innerHeight && r.top > 340
        ? { left, bottom: window.innerHeight - r.top + 4 }
        : { left, top: r.bottom + 4 }
    )
  }, [open])

  useEffect(() => {
    if (!open || !pos) return
    const all = items()
    ;(all.find((b) => b.getAttribute('aria-checked') === 'true') ?? all[0])?.focus()
    const away = (e: MouseEvent): void => {
      if (!menu.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node)) close(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open, pos, close])

  if (!item) return null
  const error = errors[file]
  const chip = callTypeChipText(item, error)
  const needs = !error && (item.needsClassification || item.category === 'unknown')
  const current = currentValue(item)
  const working = busy.has(file)

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const all = items()
    const action = menuKey(e.key, all.indexOf(document.activeElement as HTMLButtonElement), all.length)
    if (action.kind === 'none') return
    if (action.kind === 'focus') {
      e.preventDefault()
      all[action.index]?.focus()
      return
    }
    // Escape must not bubble to the app's global handler, which would close the whole History panel.
    if (e.key === 'Escape') e.stopPropagation()
    close(action.restoreFocus)
  }

  return (
    <span className="relative flex shrink-0 items-center">
      <button
        ref={trigger}
        type="button"
        tabIndex={tabIndex}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={chip.name}
        title={chip.title}
        disabled={working}
        onClick={() => setOpen((v) => !v)}
        className={`no-drag focus-ring flex max-w-[150px] shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-60 ${
          error
            ? 'bg-black/25 text-[var(--color-danger)] ring-1 ring-inset ring-[var(--color-danger)]/40'
            : needs
              ? 'bg-[var(--color-accent-soft)] text-[color:var(--color-accent-text)] ring-1 ring-inset ring-[var(--color-accent)]/30 hover:bg-[var(--color-accent)]/25'
              : 'bg-white/[0.06] text-[color:var(--color-ink-3)] hover:bg-white/[0.1] hover:text-[color:var(--color-ink)]'
        }`}
      >
        <Tag size={10} className="shrink-0" aria-hidden="true" />
        <span className="truncate">{working ? 'Updating…' : chip.label}</span>
        {!needs && !error && !working && (
          <span className="hidden shrink-0 text-[11px] opacity-70 min-[420px]:inline">
            {CALL_SOURCE_LABEL[item.source]}
          </span>
        )}
        <ChevronDown size={10} className="shrink-0" aria-hidden="true" />
      </button>
      <CallTypeUndoToast file={file} />
      {notes[file] && !error && (
        <span role="status" className="sr-only">
          {notes[file]}
        </span>
      )}
      {error && (
        <span role="alert" className="sr-only">
          {error}
        </span>
      )}
      {open &&
        createPortal(
          // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
          <div
            ref={menu}
            id={menuId}
            role="menu"
            aria-label="Change call type"
            onKeyDown={onMenuKey}
            style={{
              position: 'fixed',
              zIndex: 60,
              width: MENU_WIDTH,
              ...(pos ?? { left: 0, top: 0, visibility: 'hidden' })
            }}
            className="max-h-[340px] overflow-y-auto rounded-xl border border-[var(--color-hair-soft)] bg-[var(--glass-fill-strong)] backdrop-blur-xl p-1 shadow-xl"
          >
            {GROUPS.map((g) => (
              <div key={g.group} role="group" aria-label={g.group} className="py-0.5">
                <div className="px-2 pb-0.5 pt-1 text-[11px] font-semibold uppercase tracking-wide text-[color:var(--color-ink-3)]">
                  {g.group}
                </div>
                {g.choices.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={c.value === current}
                    tabIndex={-1}
                    onClick={() => {
                      close(true)
                      void changeCallType(file, c.value)
                    }}
                    className="no-drag focus-ring flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[12px] text-[color:var(--color-ink-2)] hover:bg-white/[0.08] hover:text-[color:var(--color-ink)]"
                  >
                    <span className="truncate">{c.label}</span>
                    {c.value === current && <span aria-hidden="true">✓</span>}
                  </button>
                ))}
              </div>
            ))}
          </div>,
          document.body
        )}
    </span>
  )
}
