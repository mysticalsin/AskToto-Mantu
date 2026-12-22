import { useState } from 'react'
import { Link } from 'react-router-dom'

/** Meetings the brain could not read, said out loud, with the same retry as Update Intelligence. */
export function UnreadMeetings({ count }: { count: number }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (count < 1) return null
  const bridge = typeof window === 'undefined' ? undefined : window.intelligence
  const retry = (): void => {
    if (!bridge) return
    setBusy(true)
    setError(null)
    void bridge
      .backfill()
      .then((r) => setError(r.error ?? null))
      .catch(() => setError('The retry could not start.'))
      .finally(() => setBusy(false))
  }
  return (
    <div
      role="status"
      className="mb-6 flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-300"
    >
      <span aria-hidden="true">⚠</span>
      <span>
        {count} meeting{count === 1 ? '' : 's'} could not be read
      </span>
      <Link to="/stats" className="underline">
        See details
      </Link>
      <button
        type="button"
        onClick={retry}
        disabled={busy}
        className="ml-auto rounded-md bg-mantu px-3 py-1.5 text-xs font-semibold text-white hover:bg-mantu/90 disabled:opacity-50"
      >
        {busy ? 'Retrying…' : 'Retry'}
      </button>
      {error && <span className="w-full text-xs text-rose-300">{error}</span>}
    </div>
  )
}
