import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { Building2, Clock, Command, EyeOff, FileAudio, Mic, Search, Settings, Sparkles, Upload } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import type { QuickKind } from '../../components/QuickActions'
import type { RecentMeetingRef } from '../../components/CompanyPrepPanel'
import {
  COMMAND_GROUPS,
  filterCommands,
  looksLikeCompanyQuery,
  parsePrepCommand,
  type CommandGroup,
  type CommandItem
} from '../../lib/command-palette'
import { accelLabel } from '../../lib/keys'
import { Section } from '../../ui/Section'
import { buildQuickCommands } from '../bar/useCommandPalette'
import type { ActiveTabId } from './settings-tabs'

export interface CommandsSectionProps {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings> | void
  listening?: boolean
  onClose?: () => void
  onJumpTab: (tab: ActiveTabId, notice?: string) => void
  onToggleListen?: () => void
  onCapture?: () => void
  onQuickAction?: (kind: QuickKind) => void
  onOpenIntelligence?: () => void
  onOpenHistory?: () => void
  onOpenMeeting?: (file: string) => void
  onToggleStealth?: () => void
  onOpenCoachTool?: (tool: 'prep' | 'demo', company?: string) => void
  onReset?: () => void
  /** Optional override for tests that supply recent meetings without mocking window.toto.recallList. */
  initialRecentMeetings?: readonly RecentMeetingRef[]
}

const KEYCAP_CLASS =
  'inline-flex shrink-0 items-center rounded border border-[var(--cl-border)] bg-[var(--cl-card)] px-1.5 py-0.5 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]'

function renderCommandIcon(icon?: string, group?: CommandGroup): JSX.Element {
  const key = icon ?? group ?? ''
  const cls = 'shrink-0 text-[color:var(--cl-muted-foreground)]'
  switch (key) {
    case 'prep':
    case 'company':
    case 'Prepare':
      return <Building2 size={14} className={cls} aria-hidden="true" />
    case 'mic':
    case 'listen':
    case 'Meetings':
      return <Mic size={14} className={cls} aria-hidden="true" />
    case 'import':
      return <Upload size={14} className={cls} aria-hidden="true" />
    case 'memo':
    case 'audio':
      return <FileAudio size={14} className={cls} aria-hidden="true" />
    case 'privacy':
    case 'Presence':
      return <EyeOff size={14} className={cls} aria-hidden="true" />
    case 'coach':
    case 'sparkles':
    case 'Coach':
      return <Sparkles size={14} className={cls} aria-hidden="true" />
    case 'recent':
    case 'Recent':
      return <Clock size={14} className={cls} aria-hidden="true" />
    case 'settings':
    case 'Settings':
      return <Settings size={14} className={cls} aria-hidden="true" />
    default:
      return <Command size={14} className={cls} aria-hidden="true" />
  }
}

export function CommandsSection({
  settings,
  patch,
  listening = false,
  onClose,
  onJumpTab,
  onToggleListen,
  onCapture,
  onQuickAction,
  onOpenIntelligence,
  onOpenHistory,
  onOpenMeeting,
  onToggleStealth,
  onOpenCoachTool,
  onReset,
  initialRecentMeetings
}: CommandsSectionProps): JSX.Element {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [recentMeetings, setRecentMeetings] = useState<RecentMeetingRef[]>(() =>
    initialRecentMeetings ? [...initialRecentMeetings] : []
  )

  useEffect(() => {
    if (initialRecentMeetings) return
    let active = true
    const listFn = typeof window !== 'undefined' ? window.toto?.recallList : undefined
    if (typeof listFn !== 'function') return
    void listFn()
      .then((rows) => {
        if (!active || !Array.isArray(rows)) return
        setRecentMeetings(
          rows.slice(0, 8).map((m) => ({
            id: m.file,
            title: m.title || m.file,
            ...(m.date ? { date: m.date } : {})
          }))
        )
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [initialRecentMeetings])

  const commands = useMemo<CommandItem[]>(() => {
    const closeThen = <Args extends unknown[]>(fn?: (...args: Args) => void): ((...args: Args) => void) | undefined =>
      fn
        ? (...args: Args) => {
            onClose?.()
            fn(...args)
          }
        : undefined
    return buildQuickCommands({
      settings,
      listening,
      recentMeetings,
      // Wrap only actions that leave Settings; in-place toggles (Live Coach, Private View,
      // screen-share visibility, orb style) stay in Settings, and Recent meetings open directly
      // via onOpenMeeting without first racing an intermediate onClose() view switch.
      toggleListen: closeThen(onToggleListen),
      capture: closeThen(onCapture),
      onQuickAction: closeThen(onQuickAction),
      openIntelligenceDashboard: closeThen(onOpenIntelligence),
      onOpenHistory: closeThen(onOpenHistory),
      openSettingsTab: (tab, notice) => {
        if (tab) onJumpTab(tab as ActiveTabId, notice)
      },
      onToggleStealth,
      patch,
      onOpenMeeting,
      onOpenCoachTool: closeThen(onOpenCoachTool),
      onReset: closeThen(onReset),
      includeOpenSettings: false
    })
  }, [
    listening,
    onCapture,
    onClose,
    onJumpTab,
    onOpenCoachTool,
    onOpenHistory,
    onOpenIntelligence,
    onOpenMeeting,
    onQuickAction,
    onReset,
    onToggleListen,
    onToggleStealth,
    patch,
    recentMeetings,
    settings
  ])

  const { visibleCommands, sections } = useMemo(() => {
    const trimmed = query.trim()
    const explicitPrep = parsePrepCommand(query)

    if (!trimmed) {
      const grouped: Array<{ group: CommandGroup; items: Array<{ item: CommandItem; flatIndex: number }> }> = []
      const flat: CommandItem[] = []
      for (const group of COMMAND_GROUPS) {
        const matches = commands.filter((c) => c.group === group)
        if (matches.length === 0) continue
        const indexed = matches.map((item) => {
          const flatIndex = flat.length
          flat.push(item)
          return { item, flatIndex }
        })
        grouped.push({ group, items: indexed })
      }
      return { visibleCommands: flat, sections: grouped }
    }

    const filtered = filterCommands(commands, query)
    const prepTarget = explicitPrep ?? (filtered.length === 0 && looksLikeCompanyQuery(trimmed) ? trimmed : null)
    const flat: CommandItem[] = []
    if (prepTarget) {
      flat.push({
        id: `dynamic-prep:${prepTarget.toLowerCase()}`,
        label: `Prep brief for "${prepTarget}"`,
        group: 'Prepare',
        icon: 'prep',
        shortcut: 'Return',
        run: () => {
          onOpenCoachTool?.('prep', prepTarget)
          onClose?.()
        }
      })
    }
    for (const item of filtered) flat.push(item)
    return {
      visibleCommands: flat,
      sections:
        flat.length > 0
          ? [
              {
                group: null as CommandGroup | null,
                items: flat.map((item, flatIndex) => ({ item, flatIndex }))
              }
            ]
          : []
    }
  }, [commands, onClose, onOpenCoachTool, query])

  const boundedIndex = visibleCommands.length > 0 ? Math.min(activeIndex, visibleCommands.length - 1) : 0

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Escape') {
      if (query) {
        e.preventDefault()
        e.stopPropagation()
        setQuery('')
        setActiveIndex(0)
      }
      return
    }
    if (e.key === 'ArrowDown') {
      if (visibleCommands.length === 0) return
      e.preventDefault()
      setActiveIndex((prev) => (prev + 1) % visibleCommands.length)
      return
    }
    if (e.key === 'ArrowUp') {
      if (visibleCommands.length === 0) return
      e.preventDefault()
      setActiveIndex((prev) => (prev - 1 + visibleCommands.length) % visibleCommands.length)
      return
    }
    if (e.key === 'Enter') {
      const target = visibleCommands[boundedIndex]
      if (!target) return
      if (target.id === 'toggle-listen' && !listening) {
        // Listening may start only from a click on the marked row, which run() is not. With the row in focus and the
        // key press left to run, Return is that click.
        const row = e.currentTarget
          .closest('[data-quick-commands]')
          ?.querySelector<HTMLElement>('[data-command-id="toggle-listen"]')
        row?.focus()
        return
      }
      e.preventDefault()
      target.run()
    }
  }

  return (
    <Section
      title="Quick commands"
      desc="Run any Métis action or type prep <company> to open a company brief in Right-Side Coach Edge."
      icon={Command}
    >
      <div className="flex flex-col gap-3" data-quick-commands>
        <div className="relative flex items-center">
          <Search
            size={13}
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 text-[color:var(--cl-muted-foreground)]"
          />
          <input
            type="text"
            value={query}
            aria-label="Search quick commands or type prep and a company"
            placeholder="Search commands or type prep <company>..."
            onChange={(e) => {
              setQuery(e.target.value)
              setActiveIndex(0)
            }}
            onKeyDown={handleKeyDown}
            className="no-drag cl-input cl-focus w-full py-1.5 pl-8 pr-3 text-[12px] text-[color:var(--cl-foreground)] placeholder:text-[color:var(--cl-muted-foreground)]"
          />
        </div>

        <div
          role="listbox"
          aria-label="Quick commands"
          className="scroll-thin flex max-h-[300px] flex-col gap-1 overflow-y-auto rounded-[10px] border border-[var(--cl-border)] bg-[var(--cl-card)] p-1.5"
        >
          {visibleCommands.length === 0 ? (
            <p className="m-0 px-3 py-4 text-center text-[12px] text-[color:var(--cl-muted-foreground)]">
              No matching commands.
            </p>
          ) : (
            sections.map((section, sectionIdx) => (
              <div key={section.group ?? `results-${sectionIdx}`} className="flex flex-col gap-0.5">
                {section.group && (
                  <div className="cl-eyebrow px-2 pb-0.5 pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-[color:var(--cl-muted-foreground)]">
                    {section.group}
                  </div>
                )}
                {section.items.map(({ item, flatIndex }) => {
                  const isActive = flatIndex === boundedIndex
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      data-command-id={item.id}
                      // Listening may start only from a marked click (preload).
                      data-metis-meeting-start={item.id === 'toggle-listen' && !listening ? '' : undefined}
                      onMouseEnter={() => setActiveIndex(flatIndex)}
                      onClick={() => item.run()}
                      className={[
                        'no-drag cl-focus flex min-h-[32px] w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] transition-colors',
                        isActive
                          ? 'bg-[var(--cl-primary-soft)] text-[color:var(--cl-foreground)]'
                          : 'text-[color:var(--cl-foreground)] hover:bg-[var(--color-chip-wash)]'
                      ].join(' ')}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {renderCommandIcon(item.icon, item.group)}
                        <span className="truncate font-medium">{item.label}</span>
                      </span>
                      {item.shortcut ? <span className={KEYCAP_CLASS}>{accelLabel(item.shortcut)}</span> : null}
                    </button>
                  )
                })}
              </div>
            ))
          )}
        </div>
      </div>
    </Section>
  )
}
