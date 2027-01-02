import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { slug } from '../lib/slug'

export interface ListItem {
  id: string
  name: string
  meta?: string
  /** Why it may need a look, in words. */
  reason?: string
}

const PAGE = 50

/** Up and down move along the list; Enter and Space are the buttons' own. */
function moveFocus(e: KeyboardEvent<HTMLUListElement>): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const buttons = [...e.currentTarget.querySelectorAll('button')]
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const next = buttons[at + (e.key === 'ArrowDown' ? 1 : -1)]
  if (!next) return
  e.preventDefault()
  next.focus()
}

/** A searchable list beside a detail page, fifty rows at a time. */
export function EntityList({
  label,
  items,
  selected,
  onSelect,
  header
}: {
  label: string
  items: ListItem[]
  selected: string
  onSelect: (id: string) => void
  header?: ReactNode
}) {
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const q = slug(query)
  const found = query.trim() ? items.filter((i) => slug(`${i.name} ${i.meta ?? ''}`).includes(q)) : items
  return (
    <div className="flex min-w-0 flex-col gap-2 lg:sticky lg:top-16 lg:max-h-[calc(100vh-5rem)]">
      {header}
      <input
        type="search"
        aria-label={`Search ${label}`}
        placeholder={`Search ${label}`}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setLimit(PAGE)
        }}
        className="rounded-md border border-white/15 bg-[var(--color-mantu-surface)] px-3 py-1.5 text-sm text-white/95 placeholder:text-white/60"
      />
      <ul onKeyDown={moveFocus} className="max-h-64 space-y-1 overflow-y-auto p-0.5 lg:max-h-none lg:min-h-0 lg:flex-1">
        {found.slice(0, limit).map((item) => (
          <li key={item.id}>
            <button
              type="button"
              aria-current={item.id === selected ? 'true' : undefined}
              onClick={() => onSelect(item.id)}
              className={`block w-full rounded-lg border px-3 py-1.5 text-left ${
                item.id === selected ? 'border-mantu-light bg-mantu/25' : 'border-white/10 bg-white/5 hover:border-mantu-light'
              }`}
            >
              <span className="block text-sm text-white/95 [overflow-wrap:anywhere]">{item.name}</span>
              {item.meta && <span className="block text-xs text-white/60">{item.meta}</span>}
              {item.reason && <span className="block text-xs text-amber-200">{item.reason}</span>}
            </button>
          </li>
        ))}
        {found.length === 0 && <li className="px-1 text-xs text-white/60">Nothing by that name.</li>}
      </ul>
      {found.length > limit && (
        <button type="button" onClick={() => setLimit((n) => n + PAGE)} className="text-left text-xs font-semibold text-mantu-light hover:underline">
          Show {Math.min(PAGE, found.length - limit)} more
        </button>
      )}
    </div>
  )
}

/** The two filters of the accounts list. People keep their own address, so links to a person still work. */
export function AccountsOrPeople({ active, link }: { active: 'accounts' | 'people'; link: (to: string, label: string, current: boolean) => ReactNode }) {
  return (
    <div className="flex gap-1">
      {link('/accounts', 'Accounts', active === 'accounts')}
      {link('/people', 'People', active === 'people')}
    </div>
  )
}
