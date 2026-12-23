import { useState } from 'react'
import type { DashboardData } from '../types/data'

/** The last merge made here, kept while the view re-mounts so its Undo stays reachable. */
let lastMerge: { seq: number; label: string } | null = null

const button =
  'rounded-md border border-white/15 bg-white/5 px-3 py-1 text-xs font-semibold text-slate-300 hover:bg-white/10 disabled:opacity-40'

/** "Same company? Acme / Acme Inc." A person decides; the answer goes through the journaled merge. */
export function SameCompany({ data }: { data: DashboardData }) {
  const [merge, setMerge] = useState(lastMerge)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const suggestions = data.company_suggestions ?? []
  if (suggestions.length === 0 && !merge) return null
  const run = (act: () => Promise<{ ok: boolean; error?: string; seq?: number }> | undefined, then: (seq?: number) => void) => {
    setBusy(true)
    setError(null)
    void Promise.resolve(act())
      .then((r) => (r?.ok ? then(r.seq) : setError(r?.error ?? 'That did not work.')))
      .catch(() => setError('That did not work.'))
      .finally(() => setBusy(false))
  }
  const remember = (next: typeof lastMerge): void => {
    lastMerge = next
    setMerge(next)
  }
  return (
    <section aria-label="Same company?" className="mt-4 space-y-2 text-sm text-white/85">
      {suggestions.map(({ a, b }) => (
        <div key={`${a.id}|${b.id}`} className="flex flex-wrap items-center gap-2">
          <span>
            Same company? {a.name} / {b.name}
          </span>
          <button
            type="button"
            disabled={busy}
            className={button}
            onClick={() =>
              run(
                () => window.intelligence?.companyMerge?.(a.id, b.id),
                (seq) => remember(seq !== undefined ? { seq, label: `${a.name} / ${b.name}` } : null)
              )
            }
          >
            Merge
          </button>
          <button
            type="button"
            disabled={busy}
            className={button}
            onClick={() => run(() => window.intelligence?.companyKeepApart?.(a.id, b.id), () => {})}
          >
            Keep apart
          </button>
        </div>
      ))}
      {merge && (
        <div className="flex flex-wrap items-center gap-2 text-white/60">
          <span>Merged {merge.label}.</span>
          <button
            type="button"
            disabled={busy}
            className={button}
            onClick={() => run(() => window.intelligence?.companyUndo?.(merge.seq), () => remember(null))}
          >
            Undo
          </button>
        </div>
      )}
      {error && <div className="text-xs text-rose-300">{error}</div>}
    </section>
  )
}
