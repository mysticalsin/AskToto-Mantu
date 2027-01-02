import { NavLink, useLocation } from 'react-router-dom'
import { IntelligenceUpdateButton } from './IntelligenceUpdateButton'
import type { BrainStatusSnapshot } from '../lib/status-refresh'

const links = [
  { to: '/', label: 'Today', end: true },
  { to: '/deals', label: 'Deals' },
  { to: '/accounts', label: 'Accounts', also: '/people' },
  { to: '/meetings', label: 'Meetings' },
  { to: '/coaching', label: 'Coaching' }
]
const moreLinks = [
  { to: '/graph', label: 'Relationships' },
  { to: '/stats', label: 'Numbers' }
]
const tab = (active: boolean): string =>
  `block rounded-md px-3 py-1.5 text-sm font-medium ${active ? 'bg-mantu text-white shadow' : 'text-white/80 hover:bg-white/10 hover:text-white'}`

export function NavBar({
  status,
  refreshStatus
}: {
  status: BrainStatusSnapshot | null
  refreshStatus: () => Promise<BrainStatusSnapshot | null>
}) {
  const { pathname } = useLocation()
  return (
    // win-drag: lets you grab the header anywhere to move this normal-framed window, not just the thin
    // OS title bar above it (CSS-only — no JS drag here, since the vis-network graph view and selectable
    // text below would fight a JS pointer-based drag). Every interactive child opts back out via
    // win-no-drag so its clicks still land.
    <header className="win-drag sticky top-0 z-20 border-b border-[var(--color-mantu-border)] bg-[var(--color-mantu-bg)]/90 backdrop-blur">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-6 py-2">
        <div className="flex items-center gap-3">
          {/* Real Mantu "M" mark (same asset as the app icon), not the favicon's stylized bolt shape.
              BASE_URL keeps it working in the packaged file:// build. */}
          <img
            src={`${import.meta.env.BASE_URL}mantu-mark.png`}
            alt="Mantu"
            className="h-8 w-8 shrink-0 rounded-lg object-contain"
          />
          <div className="hidden text-sm font-semibold text-white/90 lg:block">Mantu Intelligence</div>
        </div>
        <nav aria-label="Views" className="win-no-drag flex flex-wrap items-center gap-1 rounded-lg bg-white/5 p-1">
          {links.map((l) => (
            <NavLink key={l.to} to={l.to} end={l.end} className={({ isActive }) => tab(isActive || l.also === pathname)}>
              {l.label}
            </NavLink>
          ))}
          <details className="relative">
            <summary className={`cursor-pointer list-none ${tab(moreLinks.some((l) => l.to === pathname))}`}>More</summary>
            <div className="absolute right-0 top-full z-30 mt-1 w-40 rounded-lg border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface-2)] p-1">
              {moreLinks.map((l) => (
                <NavLink
                  key={l.to}
                  to={l.to}
                  className={({ isActive }) => tab(isActive)}
                  onClick={(e) => e.currentTarget.closest('details')?.removeAttribute('open')}
                >
                  {l.label}
                </NavLink>
              ))}
            </div>
          </details>
        </nav>
        <div className="flex items-center gap-3">
          <IntelligenceUpdateButton status={status} refreshStatus={refreshStatus} />
        </div>
      </div>
    </header>
  )
}
