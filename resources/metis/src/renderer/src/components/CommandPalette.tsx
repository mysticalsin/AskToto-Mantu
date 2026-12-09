import { useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react'
import {
  ArrowLeft,
  Building2,
  Clock,
  Command,
  EyeOff,
  FileAudio,
  Mic,
  Search,
  Settings,
  Sparkles,
  Upload
} from 'lucide-react'
import type { IntelTestReply } from '@shared/live-coach/company-intel'
import {
  COMMAND_GROUPS,
  filterCommands,
  looksLikeCompanyQuery,
  parsePrepCommand,
  type CommandGroup,
  type CommandItem,
  type CommandPaletteEvent,
  type CommandPaletteState
} from '../lib/command-palette'
import { accelLabel } from '../lib/keys'
import { CompanyPrepPanel, type RecentMeetingRef } from './CompanyPrepPanel'

export interface CommandPaletteProps {
  state: CommandPaletteState
  dispatch: (event: CommandPaletteEvent) => void
  commands: readonly CommandItem[]
  recentMeetings?: readonly RecentMeetingRef[]
  onOpenMeeting?: (id: string) => void
  lookupCompany?: (company: string) => Promise<IntelTestReply>
  onEnableMajorMedia?: () => Promise<void>
  onPinToScratchpad?: (text: string) => void
  renderCoachDemo?: () => JSX.Element | null
}

const KEYCAP =
  'inline-flex shrink-0 items-center rounded-[6px] border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-1.5 py-0.5 text-[11px] font-medium text-[color:var(--color-ink-3)]'

function renderIcon(icon?: string, group?: CommandGroup): JSX.Element {
  const key = icon ?? group ?? ''
  const cls = 'shrink-0 text-[color:var(--color-ink-3)]'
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

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false
}

export function CommandPalette({
  state,
  dispatch,
  commands,
  recentMeetings,
  onOpenMeeting,
  lookupCompany,
  onEnableMajorMedia,
  onPinToScratchpad,
  renderCoachDemo
}: CommandPaletteProps): JSX.Element | null {
  const isOpen = state.phase === 'open'
  const [entered, setEntered] = useState(false)

  useEffect(() => {
    if (!isOpen) {
      setEntered(false)
      return undefined
    }
    if (prefersReducedMotion()) {
      setEntered(true)
      return undefined
    }
    const raf =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(() => setEntered(true))
        : (setTimeout(() => setEntered(true), 0) as unknown as number)
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      else clearTimeout(raf)
    }
  }, [isOpen])

  const query = state.phase === 'open' && state.mode === 'commands' ? state.query : ''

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
        run: () => dispatch({ type: 'enter-prep', company: prepTarget })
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
  }, [commands, dispatch, query])

  if (state.phase !== 'open') return null

  const activeIndex =
    state.mode === 'commands' && visibleCommands.length > 0
      ? Math.min(state.activeIndex, visibleCommands.length - 1)
      : 0

  const handleKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      dispatch({ type: 'close' })
      return
    }
    if (state.mode !== 'commands') return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      dispatch({ type: 'move', delta: 1, count: visibleCommands.length })
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      dispatch({ type: 'move', delta: -1, count: visibleCommands.length })
      return
    }
    if (e.key === 'Enter') {
      const target = visibleCommands[activeIndex]
      if (!target) return
      e.preventDefault()
      target.run()
    }
  }

  const reduced = prefersReducedMotion()
  const surfaceStyle: CSSProperties = {
    background: 'var(--glass-fill-strong)',
    backdropFilter: 'blur(28px) saturate(160%)',
    WebkitBackdropFilter: 'blur(28px) saturate(160%)',
    boxShadow: 'var(--shadow-float)',
    willChange: 'transform, opacity',
    transform: entered || reduced ? 'translateY(0) scale(1)' : 'translateY(-6px) scale(0.985)',
    opacity: entered || reduced ? 1 : 0,
    transition: reduced
      ? 'none'
      : 'transform 140ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms cubic-bezier(0.22, 1, 0.36, 1)'
  }

  const escLabel = accelLabel('Esc')

  return (
    <div
      data-command-palette-backdrop
      onClick={() => dispatch({ type: 'close' })}
      className="no-drag relative z-[var(--z-popover)] flex w-full items-start justify-center px-3 pt-2 pb-2"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        data-command-palette
        data-palette-mode={state.mode}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        style={surfaceStyle}
        className="no-drag flex w-full max-w-[540px] flex-col overflow-hidden rounded-[16px] border border-[var(--color-hair-strong)] text-[color:var(--color-ink)]"
      >
        {state.mode === 'commands' && (
          <>
            <div className="flex h-[44px] items-center gap-2 border-b border-[var(--color-hair-soft)] px-3">
              <Search size={14} className="shrink-0 text-[color:var(--color-ink-3)]" aria-hidden="true" />
              <input
                type="text"
                aria-label="Search commands or type prep and a company"
                value={state.query}
                autoFocus
                placeholder="Type a command or prep <company>..."
                onChange={(e) => dispatch({ type: 'set-query', query: e.target.value })}
                className="no-drag min-w-0 flex-1 bg-transparent text-[13px] text-[color:var(--color-ink)] placeholder:text-[color:var(--color-ink-3)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => dispatch({ type: 'close' })}
                aria-label="Close command palette"
                className={`${KEYCAP} no-drag cl-focus cursor-pointer transition-colors hover:border-[var(--color-hair-strong)] hover:text-[color:var(--color-ink)]`}
              >
                {escLabel}
              </button>
            </div>

            <div role="listbox" aria-label="Commands" className="flex max-h-[340px] flex-col overflow-y-auto p-1.5">
              {visibleCommands.length === 0 ? (
                <p className="px-3 py-4 text-center text-[12px] text-[color:var(--color-ink-3)]">
                  No matching commands.
                </p>
              ) : (
                sections.map((section, sectionIdx) => (
                  <div key={section.group ?? `results-${sectionIdx}`} className="flex flex-col">
                    {section.group && (
                      <div className="px-2.5 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-[color:var(--color-ink-3)]">
                        {section.group}
                      </div>
                    )}
                    {section.items.map(({ item, flatIndex }) => {
                      const isActive = flatIndex === activeIndex
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          data-command-id={item.id}
                          onClick={() => item.run()}
                          className={`no-drag cl-focus flex h-[36px] w-full items-center justify-between gap-2 rounded-[10px] px-2.5 text-left text-[13px] transition-colors ${
                            isActive
                              ? 'bg-[var(--color-re-active-fill)] text-[color:var(--color-ink)]'
                              : 'text-[color:var(--color-ink-2)] hover:bg-[var(--color-re-fill-10)] hover:text-[color:var(--color-ink)]'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            {renderIcon(item.icon, item.group)}
                            <span className="truncate font-medium">{item.label}</span>
                          </span>
                          {item.shortcut && <span className={KEYCAP}>{accelLabel(item.shortcut)}</span>}
                        </button>
                      )
                    })}
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {state.mode === 'prep' && (
          <div className="max-h-[400px] overflow-y-auto">
            <CompanyPrepPanel
              initialCompany={state.company}
              recentMeetings={recentMeetings}
              onOpenMeeting={(id) => {
                onOpenMeeting?.(id)
                dispatch({ type: 'close' })
              }}
              lookupCompany={lookupCompany}
              onEnableMajorMedia={onEnableMajorMedia}
              onPinToScratchpad={onPinToScratchpad}
              onBack={() => dispatch({ type: 'back-to-commands' })}
            />
          </div>
        )}

        {state.mode === 'coach-demo' && (
          <div className="flex flex-col" data-command-palette-coach-demo>
            <div className="flex h-[44px] shrink-0 items-center justify-between gap-2 border-b border-[var(--color-hair-soft)] px-3">
              <button
                type="button"
                onClick={() => dispatch({ type: 'back-to-commands' })}
                aria-label="Back to commands"
                className="no-drag cl-focus inline-flex items-center gap-1.5 rounded-full border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2.5 py-1 text-[12px] font-medium text-[color:var(--color-ink)] transition-colors hover:border-[var(--color-hair-strong)] hover:bg-[var(--color-re-fill-10)]"
              >
                <ArrowLeft size={13} aria-hidden="true" />
                <span>Back</span>
              </button>
              <span className="text-[12px] font-medium text-[color:var(--color-ink-2)]">Live Coach preview</span>
              <button
                type="button"
                onClick={() => dispatch({ type: 'close' })}
                aria-label="Close command palette"
                className={`${KEYCAP} no-drag cl-focus cursor-pointer transition-colors hover:border-[var(--color-hair-strong)] hover:text-[color:var(--color-ink)]`}
              >
                {escLabel}
              </button>
            </div>
            <div className="max-h-[420px] overflow-y-auto p-3">{renderCoachDemo?.() ?? null}</div>
          </div>
        )}
      </div>
    </div>
  )
}
