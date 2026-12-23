import { useState } from 'react'
import type { DashboardData } from '../types/data'
import { findTargets, recentAccounts, type Target } from '../lib/today'

const chip = 'rounded-full border border-white/15 bg-white/5 px-2.5 py-0.5 text-xs text-white/85 hover:border-mantu-light'

/** The one box of the first screen: type who the call is with. Unplanned calls work the same as planned ones. */
export function PrepareCall({ data, onPick }: { data: DashboardData; onPick: (target: Target) => void }) {
  const [query, setQuery] = useState('')
  const typed = query.trim() !== ''
  const shown = typed ? findTargets(data, query) : recentAccounts(data)
  const pick = (target: Target): void => {
    setQuery('')
    onPick(target)
  }
  return (
    <div className="min-w-0 flex-1">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (typed && shown[0]) pick(shown[0])
        }}
      >
        <label htmlFor="prepare-call" className="text-sm font-semibold text-white/90">
          Prepare a call
        </label>
        <input
          id="prepare-call"
          type="search"
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Account, person or deal"
          className="min-w-[240px] flex-1 rounded-md border border-white/15 bg-[var(--color-mantu-surface)] px-3 py-1.5 text-sm text-white/95 placeholder:text-white/60"
        />
      </form>
      <div className="mt-1.5 flex min-h-6 flex-wrap items-center gap-1.5 text-xs text-white/60">
        {shown.length > 0 && <span>{typed ? 'Matches:' : 'Met last:'}</span>}
        {shown.map((t) => (
          <button key={`${t.kind}:${t.id}`} type="button" onClick={() => pick(t)} className={chip}>
            {t.label}
            {typed && <span className="text-white/60"> · {t.kind}</span>}
          </button>
        ))}
        {typed && shown.length === 0 && <span>Nothing by that name in your meetings.</span>}
      </div>
    </div>
  )
}
