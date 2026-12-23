import { Suspense, lazy, useEffect, useMemo, useState } from 'react'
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
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!loading) return
    const timer = setTimeout(() => setSlow(true), 3000)
    return () => clearTimeout(timer)
  }, [loading])

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center text-sm text-white/80" role="status">
        {slow ? 'Still reading. Many meetings take longer.' : 'Reading your meetings...'}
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
      {/* A button, not a #link: the address bar belongs to the router. */}
      <button
        type="button"
        onClick={() => document.getElementById('main')?.focus()}
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-mantu focus:px-3 focus:py-1.5 focus:text-sm focus:text-white"
      >
        Skip to content
      </button>
      <NavBar status={status} refreshStatus={refreshStatus} />
      {data?.meta.is_placeholder && <PlaceholderBanner note={data.meta.note} />}
      {/* File-mode data (no live brain bridge) always shows its age — a data.json baked months ago
          must never read as current. Live-brain mode regenerates on read, so no banner needed. */}
      {data && !data.meta.is_placeholder && !window.intelligence && (
        <div className="border-b border-white/10 bg-white/[0.03] px-4 py-1.5 text-xs text-white/60" role="status">
          Static data file{generatedLabel ? `, as of ${generatedLabel}` : ''}. Open inside Métis for live numbers.
        </div>
      )}
      {/* The numbers below are the last good read, and the newest one failed. Say so rather than
          letting a dead bridge present frozen figures as current. */}
      {data && stale && showStaleBanner && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-200"
          role="status"
        >
          <span>Showing the last successful read. The latest refresh failed: {stale}</span>
          <button
            type="button"
            onClick={reload}
            className="rounded border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-xs font-medium text-amber-100 transition-colors hover:bg-amber-400/20"
          >
            Retry
          </button>
        </div>
      )}
      {!data ? (
        <LoadingOrError loading={loading} error={error} onRetry={reload} />
      ) : (
        <SourcesContext.Provider value={sources}>
        <main id="main" tabIndex={-1} className="outline-none">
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
                    <div className="flex h-64 items-center justify-center text-sm text-white/60">
                      Loading the relationship graph…
                    </div>
                  }
                >
                  <GraphView data={data} />
                </Suspense>
              }
            />
            <Route path="/meetings" element={<MeetingsView data={data} />} />
            <Route path="*" element={<BriefingView data={data} />} />
          </Routes>
        </ErrorBoundary>
        </main>
        </SourcesContext.Provider>
      )}
    </div>
  )
}

export default function App() {
  return <DashboardRoutes />
}
