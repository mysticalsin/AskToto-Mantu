import { useEffect, useMemo } from 'react'
import { Tag } from 'lucide-react'
import { applyNeedsFilter, filesNeedingCallType, needsFilterLabel } from '@shared/call-type-menu'
import { usePlaceState } from '../../lib/list-place'
import { refreshCallTypes, useCallTypes } from './call-type-store'

const POLL_MS = 6000

export interface CallTypeFilter<T> {
  shown: T[]
  needing: number
  only: boolean
  setOnly: (v: boolean) => void
}

/**
 * Keeps the shared call-type list fresh while History is mounted and narrows the rows to the meetings that still
 * need a call type when the user asks. The filter lifts itself off when nothing is left to classify.
 */
export function useCallTypeFilter<T extends { file: string }>(items: readonly T[]): CallTypeFilter<T> {
  const { map } = useCallTypes()
  const [wanted, setOnly] = usePlaceState('needsCallType', false)
  useEffect(() => {
    void refreshCallTypes()
    const iv = setInterval(() => void refreshCallTypes(), POLL_MS)
    return () => clearInterval(iv)
  }, [])
  const needing = useMemo(() => filesNeedingCallType(map).length, [map])
  const only = wanted && needing > 0
  const shown = useMemo(() => applyNeedsFilter(items, map, only), [items, map, only])
  return { shown, needing, only, setOnly }
}

/** "Needs a call type (3)": a toggle that appears only while there are meetings to classify. */
export function CallTypeFilterBar<T>({ filter }: { filter: CallTypeFilter<T> }): JSX.Element | null {
  if (filter.needing === 0) return null
  return (
    <div className="mb-2 flex items-center gap-2">
      <button
        type="button"
        aria-pressed={filter.only}
        onClick={() => filter.setOnly(!filter.only)}
        title="Nothing is stored from these meetings until you choose a call type."
        className={`no-drag focus-ring flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
          filter.only
            ? 'bg-[var(--color-accent)] text-white'
            : 'bg-[var(--color-accent-soft)] text-[color:var(--color-accent-text)] ring-1 ring-inset ring-[var(--color-accent)]/30 hover:bg-[var(--color-accent)]/25'
        }`}
      >
        <Tag size={11} aria-hidden="true" />
        {needsFilterLabel(filter.needing)}
      </button>
      {filter.only && <span className="text-[11px] text-[color:var(--color-ink-3)]">Showing only these meetings.</span>}
    </div>
  )
}
