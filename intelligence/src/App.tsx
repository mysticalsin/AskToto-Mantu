import { Suspense, lazy, useMemo } from 'react'
import { Route, Routes, useLocation } from 'react-router-dom'
import { NavBar } from './components/NavBar'
import { ErrorBoundary } from './components/ErrorBoundary'
import { PlaceholderBanner } from './components/PlaceholderBanner'
import { useDashboardData } from './lib/useDashboardData'
import { SourcesContext } from './components/Source'
import { sourceIndex } from './lib/sources'
import { BriefingView } from './views/BriefingView'
import { CoachingView } from './views/CoachingView'
import { DealView } from './views/DealView'
import { AccountsView } from './views/AccountsView'
import { PeopleView } from './views/PeopleView'
import { StatsView } from './views/StatsView'
import { MeetingsView } from './views/MeetingsView'
import { ConnectionsView } from './views/ConnectionsView'
import { EmbedView } from './views/EmbedView'

// Lazy: GraphView drags in vis-network + vis-data — most of the whole bundle — which every other
// route otherwise pays for at cold start. Renderer code is not bytecode-compiled (that constraint
// is src/main only), so dynamic import is safe here, and Vite splits it into its own chunk.
const GraphView = lazy(() => import('./views/GraphView').then((m) => ({ default: m.GraphView })))

function formatGeneratedAt(generated: string | undefined): string {
  if (!generated || !Number.isFinite(Date.parse(generated))) return ''
  return new Date(generated).toLocaleString()
}

function LoadingOrError({
  loading,
  error,
  onRetry
}: {
  loading: boolean
  error: string | null
  onRetry?: () => void
}) {
  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center text-sm text-white/40">
        Loading dashboard data…
      </div>
    )
  }
  if (error) {
    return (
      <div className="mx-auto max-w-xl px-6 py-16 text-center">
        {/* The messages thrown upstream already name their own source (a data.json status, a dead
            brain bridge). Prefixing every one with "Failed to load data.json" told a user inside
            Métis — where data.json is never read — to go fix a file that is not involved. */}
        <p className="text-sm text-rose-300">{error}</p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="mt-4 rounded-md border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-white/85 transition-colors hover:border-mantu/50 hover:bg-mantu/20"
          >
            Retry
          </button>
        )}
      </div>
    )
  }
  return null
}

function DashboardRoutes() {
  const { data, loading, error, stale, status, refreshStatus, reload } = useDashboardData()
  // Key the boundary on the route so switching tabs remounts it fresh and clears a prior view's error;
  // NavBar sits outside it, so navigation always recovers a crashed view.
  const { pathname } = useLocation()
  const generatedLabel = formatGeneratedAt(data?.meta.generated)
  const sources = useMemo(() => (data ? sourceIndex(data) : new Map()), [data])

  const hasPopulatedEntities = Boolean(
    data &&
      (data.people.length > 0 ||
        data.accounts.length > 0 ||
        data.deals.length > 0)
  )
  // MET-023: Never duplicate the exact same error already displayed in NavBar, and never claim
  // "Showing the last successful read" when the dashboard has zero entities.
  const showStaleBanner = Boolean(
    data && stale && hasPopulatedEntities && (!status?.error || status.error.trim() !== stale.trim())
  )

  return (
    <div className="min-h-screen">
      <NavBar status={status} refreshStatus={refreshStatus} />
      {data?.meta.is_placeholder && <PlaceholderBanner note={data.meta.note} />}
      {/* File-mode data (no live brain bridge) always shows its age — a data.json baked months ago
          must never read as current. Live-brain mode regenerates on read, so no banner needed. */}
      {data && !data.meta.is_placeholder && !window.intelligence && (
        <div className="border-b border-white/10 bg-white/[0.03] px-4 py-1.5 text-[11px] text-white/50" role="status">
          Static data file{generatedLabel ? `, as of ${generatedLabel}` : ''}. Open inside Métis for live numbers.
        </div>
      )}
      {/* The numbers below are the last good read, and the newest one failed. Say so rather than
          letting a dead bridge present frozen figures as current. */}
      {data && stale && showStaleBanner && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-[11px] text-amber-200"
          role="status"
        >
          <span>Showing the last successful read. The latest refresh failed: {stale}</span>
          <button
            type="button"
            onClick={reload}
            className="rounded border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[10px] font-medium text-amber-100 transition-colors hover:bg-amber-400/20"
          >
            Retry
          </button>
        </div>
      )}
      {!data ? (
        <LoadingOrError loading={loading} error={error} onRetry={reload} />
      ) : (
        <SourcesContext.Provider value={sources}>
        <ErrorBoundary key={pathname}>
          <Routes>
            <Route path="/" element={<BriefingView data={data} />} />
            <Route path="/coaching" element={<CoachingView data={data} />} />
            <Route path="/deals" element={<DealView data={data} />} />
            <Route path="/accounts" element={<AccountsView data={data} />} />
            <Route path="/people" element={<PeopleView data={data} />} />
            <Route path="/stats" element={<StatsView data={data} />} />
            <Route
              path="/graph"
              element={
                <Suspense
                  fallback={
                    <div className="flex h-64 items-center justify-center text-sm text-white/40">
                      Loading the relationship graph…
                    </div>
                  }
                >
                  <GraphView data={data} />
                </Suspense>
              }
            />
            <Route path="/connections" element={<ConnectionsView data={data} />} />
            <Route path="/meetings" element={<MeetingsView data={data} />} />
            <Route path="*" element={<BriefingView data={data} />} />
          </Routes>
        </ErrorBoundary>
        </SourcesContext.Provider>
      )}
    </div>
  )
}

function EmbedRoute() {
  const { data, loading, error, stale } = useDashboardData()
  if (!data) {
    return (
      <div className="min-h-screen bg-[var(--color-mantu-bg)]">
        <LoadingOrError loading={loading} error={error} />
      </div>
    )
  }
  return (
    <div className="min-h-screen bg-[var(--color-mantu-bg)]">
      {/* Same rule as the full dashboard (MQA-221): the embed shows the same numbers, so it owes the
          same disclosure when they stop updating. Compact, because that is this surface's whole point. */}
      {stale && (
        <div
          className="border-b border-amber-500/30 bg-amber-500/10 px-3 py-1 text-[10px] text-amber-200"
          role="status"
        >
          Last successful read. The latest refresh failed.
        </div>
      )}
      <EmbedView data={data} />
    </div>
  )
}

export default function App() {
  return (
    <Routes>
      <Route path="/embed" element={<EmbedRoute />} />
      <Route path="/*" element={<DashboardRoutes />} />
    </Routes>
  )
}
