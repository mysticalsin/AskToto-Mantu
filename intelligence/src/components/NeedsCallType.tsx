import { CallTypeMenu } from './CallTypeMenu'
import { needingHeadline, needingRows } from '../lib/needsCallType'
import { shortDate } from '../lib/dates'
import type { CallTypeListResult } from '../../../src/shared/call-type-catalog'

/**
 * Meetings Métis could not classify with enough confidence. Nothing is stored from them until the user picks a call
 * type, so they are listed first with the one-click menu, and can be isolated in the feed below.
 */
export function NeedsCallType({
  callTypes,
  onlyNeeding,
  onToggle,
  onChanged
}: {
  callTypes: CallTypeListResult
  onlyNeeding: boolean
  onToggle: () => void
  onChanged: () => void
}) {
  const rows = needingRows(callTypes)
  if (rows.length === 0) return null
  return (
    <section
      aria-labelledby="needs-call-type-h"
      className="mt-6 rounded-xl border border-amber-400/40 bg-amber-400/5 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="needs-call-type-h" className="text-sm font-semibold text-amber-100">
          {needingHeadline(rows.length)}
        </h2>
        <button
          type="button"
          aria-pressed={onlyNeeding}
          onClick={onToggle}
          className="rounded-full bg-white/5 px-3 py-1 text-xs font-medium text-white/70 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-mantu-light aria-pressed:bg-mantu aria-pressed:text-white"
        >
          Needs a call type ({rows.length})
        </button>
      </div>
      <p className="mt-1 text-xs text-white/60">
        Nothing is stored from these meetings until you choose what kind of call each one was.
      </p>
      <ul className="mt-3 space-y-1.5">
        {rows.map(({ file, item }) => (
          <li
            key={file}
            className="flex items-center gap-3 rounded-lg border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] px-3 py-2"
          >
            <span className="w-20 flex-shrink-0 text-xs text-white/60">{shortDate(item.date)}</span>
            <span className="min-w-0 flex-1 truncate text-sm text-white/85">{item.title ?? 'Untitled meeting'}</span>
            <CallTypeMenu file={file} item={item} onChanged={onChanged} />
          </li>
        ))}
      </ul>
    </section>
  )
}
