import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { callTypeName, callTypeText, CALL_SOURCE_LABEL, type CallTypeListItem } from '../../../src/shared/call-type-catalog'
import { currentValue, menuGroups, menuKey } from '../../../src/shared/call-type-menu'
import { canSetCallType, setCallType } from '../lib/callTypes'

const GROUPS = menuGroups()
const WIDTH = 232

/** Chip text for one meeting's call type, the tooltip, and the accessible name. */
export function chipText(item: CallTypeListItem, error?: string | null): { label: string; title: string; name: string } {
  if (error) return { label: 'Not saved', title: error, name: `Call type not saved. ${error}` }
  if (item.needsClassification || item.category === 'unknown') {
    const title = 'Nothing is stored from this meeting until you choose a call type.'
    return { label: 'Needs a call type', title, name: `Needs a call type. ${title} Choose one.` }
  }
  const full = callTypeText(item)
  return { label: callTypeName(item), title: `${full}. Change call type`, name: `Call type: ${full}. Change call type` }
}

/**
 * The call-type chip of one meeting with a menu of categories and subtypes. Arrow keys move, Home/End jump, Escape
 * closes and returns focus. Choosing an item asks the host app to re-route the meeting's derived data.
 */
export function CallTypeMenu({
  file,
  item,
  onChanged
}: {
  file: string
  item: CallTypeListItem
  onChanged?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ error: string | null; note?: string } | null>(null)
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number } | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const id = useId()
  const items = (): HTMLButtonElement[] =>
    Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [])
  const close = (restore: boolean): void => {
    setOpen(false)
    if (restore) trigger.current?.focus()
  }

  useLayoutEffect(() => {
    if (!open || !trigger.current) return
    const r = trigger.current.getBoundingClientRect()
    const left = Math.max(8, Math.min(r.right - WIDTH, window.innerWidth - WIDTH - 8))
    setPos(r.bottom + 340 > window.innerHeight && r.top > 340 ? { left, bottom: window.innerHeight - r.top + 4 } : { left, top: r.bottom + 4 })
  }, [open])

  useEffect(() => {
    if (!open || !pos) return
    const all = items()
    ;(all.find((b) => b.getAttribute('aria-checked') === 'true') ?? all[0])?.focus()
    const away = (e: MouseEvent): void => {
      if (!menu.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open, pos])

  const needs = !message?.error && (item.needsClassification || item.category === 'unknown')
  const chip = chipText(item, message?.error)
  const current = currentValue(item)

  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const all = items()
    const action = menuKey(e.key, all.indexOf(document.activeElement as HTMLButtonElement), all.length)
    if (action.kind === 'none') return
    if (action.kind === 'focus') {
      e.preventDefault()
      all[action.index]?.focus()
      return
    }
    close(action.restoreFocus)
  }

  const choose = async (value: string): Promise<void> => {
    close(true)
    setBusy(true)
    setMessage(null)
    const r = await setCallType(file, value)
    setBusy(false)
    setMessage(r)
    if (!r.error) onChanged?.()
  }

  if (!canSetCallType()) {
    // Standalone/dev: show the label, but there is nothing to change it with.
    return (
      <span className="rounded-full bg-white/5 px-2 py-0.5 text-[10px] text-white/50" title={chip.title}>
        {chip.label}
      </span>
    )
  }

  return (
    <span className="relative inline-flex flex-shrink-0 items-center">
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={chip.name}
        title={chip.title}
        disabled={busy}
        onClick={() => setOpen((v) => !v)}
        className={`flex max-w-[190px] items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-mantu-light disabled:opacity-60 ${
          message?.error
            ? 'bg-rose-500/10 text-rose-200 ring-1 ring-rose-400/40'
            : needs
              ? 'bg-amber-400/10 text-amber-100 ring-1 ring-amber-400/40 hover:bg-amber-400/20'
              : 'bg-white/5 text-white/60 hover:bg-white/10 hover:text-white/85'
        }`}
      >
        <span className="truncate">{busy ? 'Updating…' : chip.label}</span>
        {!needs && !message?.error && !busy && (
          <span className="flex-shrink-0 text-[9px] text-white/35">{CALL_SOURCE_LABEL[item.source]}</span>
        )}
        <span aria-hidden="true" className="flex-shrink-0 text-[8px]">
          ▾
        </span>
      </button>
      {message?.note && (
        <span role="status" className="sr-only">
          {message.note}
        </span>
      )}
      {message?.error && (
        <span role="alert" className="sr-only">
          {message.error}
        </span>
      )}
      {open &&
        createPortal(
          <div
            ref={menu}
            id={id}
            role="menu"
            aria-label="Change call type"
            onKeyDown={onKey}
            style={{ position: 'fixed', zIndex: 60, width: WIDTH, ...(pos ?? { left: 0, top: 0, visibility: 'hidden' }) }}
            className="max-h-[340px] overflow-y-auto rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface-2)] p-1 shadow-xl"
          >
            {GROUPS.map((g) => (
              <div key={g.group} role="group" aria-label={g.group} className="py-0.5">
                <div className="px-2 pb-0.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-white/40">{g.group}</div>
                {g.choices.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={c.value === current}
                    tabIndex={-1}
                    onClick={() => void choose(c.value)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-xs text-white/70 hover:bg-white/10 hover:text-white/95 focus:bg-white/10 focus:outline-none"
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
