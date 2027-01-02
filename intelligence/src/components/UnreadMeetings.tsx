import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { DashboardData } from '../types/data'

const meetings = (n: number): string => `${n} meeting${n === 1 ? '' : 's'}`

export function unreadCounts(data: DashboardData): { failed: number; waiting: number } {
  const listed = (state: 'waiting' | 'failed'): number =>
    data.unread_total?.[state] ?? (data.unread_meetings ?? []).filter((m) => m.state === state).length
  return { failed: Math.max(data.ingest_errors.length, listed('failed')), waiting: listed('waiting') }
}

/** Meetings nothing is known about yet, said out loud: could not be read, waiting, or waiting for an AI. */
export function UnreadMeetings({ data }: { data: DashboardData }) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const { failed, waiting } = unreadCounts(data)
  if (failed + waiting === 0) return null
  const ready = data.ai_ready !== false
  const retry = (): void => {
    const bridge = typeof window === 'undefined' ? undefined : window.intelligence
    if (!bridge) return
    setBusy(true)
    setNote(null)
    void bridge
      .backfill()
      .then((r) => setNote(r.error ?? (r.deferred === 'no-provider' ? 'Connect an AI first.' : 'Retry started.')))
      .catch(() => setNote('The retry could not start.'))
      .finally(() => setBusy(false))
  }
  const [headline, explanation] = !ready
    ? ['Connect an AI to read them', `${meetings(failed + waiting)} not read yet. Connect an AI in Métis settings.`]
    : failed > 0
      ? [
          `${meetings(failed)} could not be read`,
          `Nothing from them is shown until they are read.${waiting ? ` ${meetings(waiting)} more waiting.` : ''}`
        ]
      : [
          `${meetings(waiting)} waiting to be read`,
          'Métis reads them in the background, newest first, when the computer is idle.'
        ]
  return (
    <div className="mb-6 flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-300">
      <span aria-hidden="true">⚠</span>
      <span role="status">
        <span className="block font-semibold">{headline}</span>
        <span className="block text-xs">{explanation}</span>
      </span>
      {ready && failed > 0 && (
        <>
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
        </>
      )}
      <span aria-live="polite" className="w-full text-xs empty:hidden">
        {note}
      </span>
    </div>
  )
}
