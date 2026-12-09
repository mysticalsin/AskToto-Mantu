import { useCallback, useEffect, useMemo, useReducer, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import type { CoachCue } from '@shared/live-coach/types'
import {
  INITIAL_COMMAND_PALETTE_STATE,
  reduceCommandPalette,
  type CommandItem,
  type CommandPaletteEvent,
  type CommandPaletteState
} from '../../lib/command-palette'
import type { RecentMeetingRef } from '../../components/CompanyPrepPanel'

export interface UseCommandPaletteInput {
  settings: PublicSettings | null
  listening: boolean
  disabled?: boolean
  minimized: boolean
  unminimize: () => void
  revealOverlay?: () => void
  toggleListen: () => void
  capture: () => void
  onQuickAction: (kind: 'what-next' | 'factcheck' | 'followup') => void
  openIntelligenceDashboard: () => void
  onBarHistory: () => void
  openSettings: (tab?: string, notice?: string) => void
  onToggleStealth: () => void
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings> | void
  submitAsk: (prompt: string) => void
  onOpenMeeting?: (file: string) => void
  /** When provided, routes Coach-only prep and preview strictly into the right-side Coach Edge window. */
  onOpenCoachTool?: (tool: 'prep' | 'demo', company?: string) => void
}

export interface UseCommandPaletteApi {
  state: CommandPaletteState
  dispatch: (event: CommandPaletteEvent) => void
  commands: readonly CommandItem[]
  recentMeetings: readonly RecentMeetingRef[]
  enableMajorMedia: () => Promise<void>
  pinToScratchpad: (text: string) => void
  askDeeperFromCue: (cue: CoachCue) => void
}

const SCRATCHPAD_KEY = 'metis.coach.scratchpad'

function appendLocalScratchpad(text: string): void {
  const clean = text.trim()
  if (!clean) return
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(SCRATCHPAD_KEY)
      const prev: unknown = raw ? JSON.parse(raw) : []
      const list = Array.isArray(prev) ? prev.filter((item): item is string => typeof item === 'string') : []
      window.localStorage.setItem(SCRATCHPAD_KEY, JSON.stringify([...list, clean]))
    }
  } catch {
    // Best-effort local storage persistence
  }
}

export function buildCueDeeperPrompt(cue: CoachCue): string {
  const cite = cue.citation ? ` (source: ${cue.citation})` : ''
  return `Unpack this live call cue into 3 crisp, concrete talking points I can say right now: "${cue.say}"${cite}. Context: ${cue.why}`
}

/**
 * Controller for the universal Cmd+K / Ctrl+K Command Palette, Company Prep Dossier, and Live Coach preview.
 * Keeps App.tsx and BarContainer.tsx minimal while giving 1-keystroke access to every Metis capability.
 */
export function useCommandPalette(input: UseCommandPaletteInput): UseCommandPaletteApi {
  const {
    settings,
    listening,
    disabled = false,
    minimized,
    unminimize,
    revealOverlay,
    toggleListen,
    capture,
    onQuickAction,
    openIntelligenceDashboard,
    onBarHistory,
    openSettings,
    onToggleStealth,
    patch,
    submitAsk,
    onOpenMeeting,
    onOpenCoachTool
  } = input

  const [state, dispatch] = useReducer(reduceCommandPalette, INITIAL_COMMAND_PALETTE_STATE)
  const [recentMeetings, setRecentMeetings] = useState<RecentMeetingRef[]>([])

  // Global Cmd+K (macOS) / Ctrl+K (Windows/Linux) toggle while inside Metis overlay.
  useEffect(() => {
    if (disabled || typeof window === 'undefined') return
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        const target = e.target as HTMLElement | null
        if (target?.dataset?.shortcutRecorder === 'true') return
        e.preventDefault()
        if (minimized) unminimize()
        revealOverlay?.()
        dispatch({ type: 'toggle' })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [disabled, minimized, revealOverlay, unminimize])

  // Lazily refresh recent meetings when palette opens.
  useEffect(() => {
    if (state.phase !== 'open') return
    let active = true
    const listFn = window.toto?.recallList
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
  }, [state.phase])

  const enableMajorMedia = useCallback(async (): Promise<void> => {
    const current = settings?.companyIntelSources ?? {}
    await Promise.resolve(
      patch({
        companyIntelSources: {
          ...current,
          'gdelt-news': true,
          'publisher-feeds': true
        }
      })
    )
  }, [patch, settings?.companyIntelSources])

  const pinToScratchpad = useCallback((text: string): void => {
    appendLocalScratchpad(text)
  }, [])

  const askDeeperFromCue = useCallback(
    (cue: CoachCue): void => {
      if (minimized) unminimize()
      dispatch({ type: 'close' })
      submitAsk(buildCueDeeperPrompt(cue))
    },
    [minimized, submitAsk, unminimize]
  )

  const commands = useMemo<CommandItem[]>(() => {
    const runAndClose = (fn: () => void): (() => void) => () => {
      dispatch({ type: 'close' })
      fn()
    }
    const items: CommandItem[] = [
      {
        id: 'prep-company',
        label: 'Prep for a meeting (Coach)',
        group: 'Prepare',
        icon: 'prep',
        keywords: ['company', 'intel', 'bbc', 'forbes', 'ft', 'reuters', 'bloomberg', 'research', 'dossier', 'account', 'meeting'],
        run: () => {
          if (onOpenCoachTool) {
            dispatch({ type: 'close' })
            onOpenCoachTool('prep', '')
          } else {
            dispatch({ type: 'enter-prep', company: '' })
          }
        }
      },
      {
        id: 'coach-demo',
        label: 'Try Live Coach (Coach)',
        group: 'Coach',
        icon: 'coach',
        keywords: ['simulate', 'demo', 'objection', 'reflex', 'live coach', 'test'],
        run: () => {
          if (onOpenCoachTool) {
            dispatch({ type: 'close' })
            onOpenCoachTool('demo')
          } else {
            dispatch({ type: 'enter-coach-demo' })
          }
        }
      },
      {
        id: 'toggle-listen',
        label: listening ? 'Stop listening' : 'Start listening',
        group: 'Meetings',
        icon: 'listen',
        shortcut: settings?.shortcuts?.listen ?? 'CommandOrControl+Shift+L',
        keywords: ['record', 'meeting', 'transcribe', 'audio', 'call'],
        run: runAndClose(toggleListen)
      },
      {
        id: 'import-audio',
        label: 'Import meeting audio',
        group: 'Meetings',
        icon: 'import',
        keywords: ['upload', 'mp3', 'wav', 'm4a', 'recording', 'file'],
        run: runAndClose(() => {
          void window.toto?.importAudioPick?.()
        })
      },
      {
        id: 'open-history',
        label: 'Past meetings',
        group: 'Meetings',
        icon: 'recent',
        keywords: ['history', 'recall', 'notes', 'recap', 'transcripts'],
        run: runAndClose(onBarHistory)
      },
      {
        id: 'open-brain',
        label: 'Intelligence dashboard',
        group: 'Meetings',
        icon: 'sparkles',
        keywords: ['brain', 'graph', 'insights', 'time saved'],
        run: runAndClose(openIntelligenceDashboard)
      },
      {
        id: 'capture-screen',
        label: 'Capture screen',
        group: 'Meetings',
        icon: 'sparkles',
        shortcut: settings?.shortcuts?.capture ?? 'CommandOrControl+Shift+Space',
        keywords: ['screenshot', 'ask screen', 'vision'],
        run: runAndClose(capture)
      },
      {
        id: 'ask-what-next',
        label: 'What should I say next',
        group: 'Coach',
        icon: 'coach',
        keywords: ['suggest', 'next', 'reply', 'prompt'],
        run: runAndClose(() => onQuickAction('what-next'))
      },
      {
        id: 'ask-fact-check',
        label: 'Fact check last point',
        group: 'Coach',
        icon: 'coach',
        keywords: ['verify', 'check', 'claim'],
        run: runAndClose(() => onQuickAction('factcheck'))
      },
      {
        id: 'toggle-live-coach',
        label: settings?.liveCoach ? 'Turn off Live Coach' : 'Turn on Live Coach',
        group: 'Coach',
        icon: 'coach',
        keywords: ['coach', 'enable', 'disable', 'edge'],
        run: runAndClose(() => {
          void patch({ liveCoach: !(settings?.liveCoach ?? false) })
        })
      },
      {
        id: 'toggle-stealth',
        label: settings?.contentProtection ? 'Show in screen share' : 'Hide from screen share',
        group: 'Presence',
        icon: 'privacy',
        keywords: ['stealth', 'invisible', 'privacy', 'capture', 'zoom', 'teams'],
        run: runAndClose(onToggleStealth)
      },
      {
        id: 'toggle-private-view',
        label: settings?.privateView ? 'Disable Private View' : 'Enable Private View',
        group: 'Presence',
        icon: 'privacy',
        keywords: ['private', 'screen', 'block'],
        run: runAndClose(() => {
          void patch({ privateView: !(settings?.privateView ?? false) })
        })
      },
      {
        id: 'orb-glass',
        label: 'Switch orb to Glass',
        group: 'Presence',
        icon: 'sparkles',
        keywords: ['orb', 'presence', 'style', 'appearance'],
        run: runAndClose(() => {
          void patch({ overlayOrbStyle: 'glass' })
        })
      },
      {
        id: 'orb-circle',
        label: 'Switch orb to Circle',
        group: 'Presence',
        icon: 'sparkles',
        keywords: ['orb', 'presence', 'style', 'appearance', 'default'],
        run: runAndClose(() => {
          void patch({ overlayOrbStyle: 'jakub' })
        })
      },
      {
        id: 'orb-sparkle',
        label: 'Switch orb to Sparkle',
        group: 'Presence',
        icon: 'sparkles',
        keywords: ['orb', 'presence', 'style', 'appearance', 'obsidian', 'particles'],
        run: runAndClose(() => {
          void patch({ overlayOrbStyle: 'obsidian' })
        })
      },
      {
        id: 'open-settings',
        label: 'Open Settings',
        group: 'Settings',
        icon: 'settings',
        shortcut: 'CommandOrControl+,',
        keywords: ['preferences', 'config', 'options'],
        run: runAndClose(() => openSettings())
      },
      {
        id: 'open-shortcuts',
        label: 'Keyboard shortcuts',
        group: 'Settings',
        icon: 'settings',
        keywords: ['keybinds', 'hotkeys', 'mac', 'windows'],
        run: runAndClose(() => openSettings('shortcuts'))
      },
      {
        id: 'open-power-integrations',
        label: 'Power and integrations',
        group: 'Settings',
        icon: 'settings',
        keywords: ['mcp', 'webhooks', 'phone', 'qr', 'companion', 'local tools'],
        run: runAndClose(() => openSettings('intelligence'))
      },
      {
        id: 'open-coach-settings',
        label: 'Coach and media intel settings',
        group: 'Settings',
        icon: 'coach',
        keywords: ['bbc', 'forbes', 'ft', 'reuters', 'bloomberg', 'company intel'],
        run: runAndClose(() => openSettings('modes'))
      }
    ]

    for (const m of recentMeetings.slice(0, 5)) {
      items.push({
        id: `recent:${m.id}`,
        label: m.title,
        group: 'Recent',
        icon: 'recent',
        keywords: [m.title, m.date ?? ''].filter(Boolean),
        run: runAndClose(() => {
          if (onOpenMeeting) onOpenMeeting(m.id)
          else onBarHistory()
        })
      })
    }

    return items
  }, [
    capture,
    listening,
    onBarHistory,
    onOpenCoachTool,
    onOpenMeeting,
    onQuickAction,
    onToggleStealth,
    openIntelligenceDashboard,
    openSettings,
    patch,
    recentMeetings,
    settings?.contentProtection,
    settings?.liveCoach,
    settings?.privateView,
    settings?.shortcuts?.capture,
    settings?.shortcuts?.listen,
    toggleListen
  ])

  return {
    state,
    dispatch,
    commands,
    recentMeetings,
    enableMajorMedia,
    pinToScratchpad,
    askDeeperFromCue
  }
}
