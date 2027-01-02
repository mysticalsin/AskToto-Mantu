import { useId } from 'react'
import { ChevronRight } from 'lucide-react'
import { SettingsReportSidebarFooter } from './SettingsReportModal'
import { preloadSettingsTab } from '@settings-tabs'
import { visibleSettingsTabs, type ActiveTabId, type SettingsTab, type TabId } from './settings-tabs'

/**
 * Settings sidebar (specs/006-settings-focus): the basics, then an "Advanced" group that stays closed until opened.
 * Each group is a vertical tab list; arrow keys, Home and End move through every listed section in order, across
 * both lists, with one roving tab stop (the APG tabs pattern).
 */
export function SettingsSidebar({
  tab,
  query,
  matchIds,
  advancedOpen,
  onToggleAdvanced,
  onSelect,
  onReport
}: {
  tab: TabId
  query: string
  matchIds: readonly string[]
  advancedOpen: boolean
  onToggleAdvanced: () => void
  /** `click` comes from a pointer or Enter on a tab; `key` from arrow keys, which keep the search text. */
  onSelect: (id: ActiveTabId, via: 'click' | 'key') => void
  onReport: () => void
}): JSX.Element {
  const advancedListId = useId()
  const searching = query.trim() !== ''
  const listed = visibleSettingsTabs({ advancedOpen, activeTab: tab, matchIds: searching ? matchIds : [] })
  const basics = listed.filter((t) => t.group === 'basics')
  const advanced = listed.filter((t) => t.group === 'advanced')

  const renderTab = (t: SettingsTab): JSX.Element => {
    const active = t.id === tab
    const matched = searching && matchIds.includes(t.id)
    return (
      <button
        key={t.id}
        type="button"
        role="tab"
        id={`settings-tab-${t.id}`}
        aria-selected={active}
        aria-controls="settings-panel"
        tabIndex={active ? 0 : -1}
        onPointerEnter={() => preloadSettingsTab(t.id)}
        onFocus={() => preloadSettingsTab(t.id)}
        onClick={() => onSelect(t.id, 'click')}
        onKeyDown={(e) => {
          const forward = e.key === 'ArrowDown' || e.key === 'ArrowRight'
          const backward = e.key === 'ArrowUp' || e.key === 'ArrowLeft'
          if (!forward && !backward && e.key !== 'Home' && e.key !== 'End') return
          e.preventDefault()
          const i = listed.findIndex((x) => x.id === t.id)
          const nextIndex =
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? listed.length - 1
                : (i + (forward ? 1 : -1) + listed.length) % listed.length
          const next = listed[nextIndex]
          onSelect(next.id, 'key')
          document.getElementById(`settings-tab-${next.id}`)?.focus()
        }}
        className={[
          'cl-focus flex w-full shrink-0 items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] font-medium transition-colors',
          active
            ? 'bg-[var(--cl-primary)] text-white'
            : matched
              ? 'text-[color:var(--cl-foreground)] ring-1 ring-inset ring-[var(--cl-primary)]/60'
              : searching
                ? 'text-[color:var(--color-ink-3)]'
                : 'text-[color:var(--cl-muted-foreground)] hover:bg-white/[0.06] hover:text-[color:var(--cl-foreground)]'
        ].join(' ')}
      >
        <t.icon size={14} className="shrink-0" />
        <span className="truncate">{t.label}</span>
      </button>
    )
  }

  return (
    <aside className="cl-sidebar no-drag flex w-[188px] shrink-0 flex-col border-r border-[var(--cl-border)]">
      <nav
        aria-label="Settings sections"
        className="scroll-thin flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-2.5"
      >
        <div role="tablist" aria-label="Basics" aria-orientation="vertical" className="flex flex-col gap-0.5">
          {basics.map(renderTab)}
        </div>
        <button
          type="button"
          data-settings-advanced-toggle=""
          aria-expanded={advancedOpen}
          aria-controls={advancedListId}
          onClick={onToggleAdvanced}
          className="cl-focus mt-2 flex w-full items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-left text-[11px] font-semibold text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]"
        >
          <ChevronRight
            size={12}
            aria-hidden="true"
            className={['shrink-0 transition-transform', advancedOpen ? 'rotate-90' : ''].join(' ')}
          />
          Advanced
        </button>
        <div
          role="tablist"
          id={advancedListId}
          aria-label="Advanced"
          aria-orientation="vertical"
          hidden={advanced.length === 0}
          className="flex flex-col gap-0.5"
        >
          {advanced.map(renderTab)}
        </div>
      </nav>
      <SettingsReportSidebarFooter onClick={onReport} />
    </aside>
  )
}
