import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { askToTurnCoachOn } from '../../lib/live-coach/turn-coach-on'
import { reportImportCommandError } from '../../components/import-command-error'
import { pickedFiles, skippedImportMessage, unstartedImportMessage } from '../../components/import-queue'
import { adaptAcceleratorForPlatform } from '@shared/accelerator'
import { DEFAULT_SHORTCUTS, type HotkeyAction, type PublicSettings } from '@shared/ipc'
import type { CoachCue } from '@shared/live-coach/types'
import {
  INITIAL_COMMAND_PALETTE_STATE,
  reduceCommandPalette,
  type CommandItem,
  type CommandPaletteEvent,
  type CommandPaletteState
} from '../../lib/command-palette'
import { isMac, isWindows } from '../../lib/keys'
import { ipcErrorMessage } from '../../lib/save-failure'
import type { RecentMeetingRef } from '../../components/CompanyPrepPanel'
import type { QuickKind } from '../../components/QuickActions'

export interface UseCommandPaletteInput {
  settings: PublicSettings | null
  listening: boolean
  disabled?: boolean
  minimized: boolean
  unminimize: () => void
  revealOverlay?: () => void
  toggleListen: () => void
  capture: () => void
  onQuickAction: (kind: QuickKind) => void
  openIntelligenceDashboard: () => void
  onBarHistory: () => void
  openSettings: (tab?: string, notice?: string) => void
  onToggleStealth: () => void
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings> | void
  submitAsk: (prompt: string) => void
  onOpenMeeting?: (file: string) => void
  /** When provided, routes Coach-only prep and preview strictly into the right-side Coach Edge window. */
  onOpenCoachTool?: (tool: 'prep' | 'demo', company?: string) => void
  /** When provided, Cmd+K / Ctrl+K invokes this handler (e.g. opening Settings > Shortcuts) instead of an overlay popup. */
  onShortcutOpen?: () => void
  onReset?: () => void
  /** When false, skips building the command list (e.g. BarContainer only uses shortcut + Coach Edge helpers). */
  buildCommands?: boolean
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

export interface QuickCommandsBuilderInput {
  settings: PublicSettings | null
  listening: boolean
  recentMeetings: readonly RecentMeetingRef[]
  afterRun?: () => void
  toggleListen?: () => void
  capture?: () => void
  onQuickAction?: (kind: QuickKind) => void
  openIntelligenceDashboard?: () => void
  onOpenHistory?: () => void
  openSettingsTab?: (tab?: string, notice?: string) => void
  onToggleStealth?: () => void
  patch?: (p: Partial<PublicSettings>) => Promise<PublicSettings> | void
  onOpenMeeting?: (file: string) => void
  onOpenCoachTool?: (tool: 'prep' | 'demo', company?: string) => void
  onEnterPrepFallback?: () => void
  onEnterCoachDemoFallback?: () => void
  onReset?: () => void
  includeOpenSettings?: boolean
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

export function resolvedCommandShortcut(
  settings: PublicSettings | null | undefined,
  action: HotkeyAction
): string | undefined {
  const hostPlatform: NodeJS.Platform = isWindows ? 'win32' : isMac ? 'darwin' : 'linux'
  const raw = settings?.shortcuts?.[action] ?? DEFAULT_SHORTCUTS[action] ?? ''
  if (!raw) return undefined
  const adapted = adaptAcceleratorForPlatform(raw, hostPlatform)
  return adapted || undefined
}

/** Picks meeting audio files, starts the batch import with returned tokens, and navigates to History. */
export async function importMeetingAudioFromCommand(onOpenHistory?: () => void, afterRun?: () => void): Promise<void> {
  const pick = window.toto?.importAudioPick
  if (typeof pick !== 'function') return
  try {
    const picked = await pick()
    if (!picked || picked.cancelled) return
    const tokens = pickedFiles(picked)
      .map((file) => file.token)
      .filter(Boolean)
    const started = tokens.length ? await window.toto.importAudioStartBatch(tokens) : []
    const problem = tokens.length
      ? (unstartedImportMessage(tokens.length, started?.length ?? tokens.length) ?? skippedImportMessage(picked))
      : (skippedImportMessage(picked) ?? 'Could not prepare the selected recordings.')
    if (problem) reportImportCommandError(problem)
    afterRun?.()
    onOpenHistory?.()
  } catch (caught) {
    reportImportCommandError(ipcErrorMessage(caught, 'Could not start the import.'))
    onOpenHistory?.()
  }
}

/** Shared command catalog used by Settings Quick commands and palette helpers. */
export function buildQuickCommands(input: QuickCommandsBuilderInput): CommandItem[] {
  const {
    settings,
    listening,
    recentMeetings,
    afterRun,
    toggleListen,
    capture,
    onQuickAction,
    openIntelligenceDashboard,
    onOpenHistory,
    openSettingsTab,
    onToggleStealth,
    patch,
    onOpenMeeting,
    onOpenCoachTool,
    onEnterPrepFallback,
    onReset,
    includeOpenSettings = true
  } = input

  const runAndFinish =
    (fn?: () => void): (() => void) =>
    () => {
      afterRun?.()
      fn?.()
    }

  const listenShortcut = resolvedCommandShortcut(settings, 'toggle-listen')
  const captureShortcut = resolvedCommandShortcut(settings, 'capture')
  const factcheckShortcut = resolvedCommandShortcut(settings, 'factcheck')
  const resetShortcut = resolvedCommandShortcut(settings, 'reset')
  const settingsShortcut = resolvedCommandShortcut(settings, 'settings') ?? 'CommandOrControl+,'

  const items: CommandItem[] = [
    {
      id: 'prep-company',
      label: 'Prep for a meeting (Coach)',
      group: 'Prepare',
      icon: 'prep',
      keywords: [
        'company',
        'intel',
        'bbc',
        'forbes',
        'ft',
        'reuters',
        'bloomberg',
        'research',
        'dossier',
        'account',
        'meeting'
      ],
      run: () => {
        if (onOpenCoachTool) {
          afterRun?.()
          onOpenCoachTool('prep', '')
        } else {
          onEnterPrepFallback?.()
        }
      }
    },
    {
      id: 'toggle-listen',
      label: listening ? 'Stop listening' : 'Start listening',
      group: 'Meetings',
      icon: 'listen',
      ...(listenShortcut ? { shortcut: listenShortcut } : {}),
      keywords: ['record', 'meeting', 'transcribe', 'audio', 'call'],
      run: runAndFinish(toggleListen)
    },
    {
      id: 'import-audio',
      label: 'Import meeting audio',
      group: 'Meetings',
      icon: 'import',
      keywords: ['upload', 'mp3', 'wav', 'm4a', 'recording', 'file'],
      run: () => {
        void importMeetingAudioFromCommand(onOpenHistory, afterRun)
      }
    },
    {
      id: 'open-history',
      label: 'Past meetings',
      group: 'Meetings',
      icon: 'recent',
      keywords: ['history', 'recall', 'notes', 'recap', 'transcripts'],
      run: runAndFinish(onOpenHistory)
    },
    {
      id: 'open-brain',
      label: 'Intelligence dashboard',
      group: 'Meetings',
      icon: 'sparkles',
      keywords: ['brain', 'graph', 'insights', 'time saved'],
      run: runAndFinish(openIntelligenceDashboard)
    },
    {
      id: 'capture-screen',
      label: 'Capture screen',
      group: 'Meetings',
      icon: 'sparkles',
      ...(captureShortcut ? { shortcut: captureShortcut } : {}),
      keywords: ['screenshot', 'ask screen', 'vision'],
      run: runAndFinish(capture)
    },
    ...(onReset
      ? [
          {
            id: 'reset-session',
            label: 'Reset conversation',
            group: 'Meetings' as const,
            icon: 'sparkles',
            ...(resetShortcut ? { shortcut: resetShortcut } : {}),
            keywords: ['clear', 'new chat', 'reset'],
            run: runAndFinish(onReset)
          }
        ]
      : []),
    {
      id: 'ask-what-next',
      label: 'What should I say next',
      group: 'Coach',
      icon: 'coach',
      keywords: ['suggest', 'next', 'reply', 'prompt'],
      run: runAndFinish(() => onQuickAction?.('whatnext'))
    },
    {
      id: 'ask-fact-check',
      label: 'Fact check last point',
      group: 'Coach',
      icon: 'coach',
      ...(factcheckShortcut ? { shortcut: factcheckShortcut } : {}),
      keywords: ['verify', 'check', 'claim'],
      run: runAndFinish(() => onQuickAction?.('factcheck'))
    },
    {
      id: 'toggle-live-coach',
      label: settings?.liveCoach ? 'Turn off Live Coach' : 'Turn on Live Coach',
      group: 'Coach',
      icon: 'coach',
      keywords: ['coach', 'enable', 'disable', 'edge'],
      run: () => {
        if (settings?.managedKeys?.includes('liveCoach')) {
          openSettingsTab?.('modes', 'Live Coach is managed by your organization.')
          return
        }
        afterRun?.()
        if (settings?.liveCoach) void patch?.({ liveCoach: false })
        else void askToTurnCoachOn(patch)
      }
    },
    {
      id: 'toggle-stealth',
      label: settings?.contentProtection ? 'Show in screen share' : 'Hide from screen share',
      group: 'Presence',
      icon: 'privacy',
      keywords: ['stealth', 'invisible', 'privacy', 'capture', 'zoom', 'teams'],
      run: runAndFinish(onToggleStealth)
    },
    {
      id: 'toggle-private-view',
      label: settings?.privateView ? 'Disable Private View' : 'Enable Private View',
      group: 'Presence',
      icon: 'privacy',
      keywords: ['private', 'screen', 'block'],
      run: () => {
        if (settings?.managedKeys?.includes('privateView')) {
          openSettingsTab?.('privacy', 'Private View is managed by your organization.')
          return
        }
        afterRun?.()
        void patch?.({ privateView: !(settings?.privateView ?? false) })
      }
    },
    {
      id: 'orb-glass',
      label: 'Switch orb to Glass',
      group: 'Presence',
      icon: 'sparkles',
      keywords: ['orb', 'presence', 'style', 'appearance'],
      run: runAndFinish(() => {
        void patch?.({ overlayOrbStyle: 'glass' })
      })
    },
    {
      id: 'orb-circle',
      label: 'Switch orb to Circle',
      group: 'Presence',
      icon: 'sparkles',
      keywords: ['orb', 'presence', 'style', 'appearance', 'default'],
      run: runAndFinish(() => {
        void patch?.({ overlayOrbStyle: 'jakub' })
      })
    },
    {
      id: 'orb-sparkle',
      label: 'Switch orb to Sparkle',
      group: 'Presence',
      icon: 'sparkles',
      keywords: ['orb', 'presence', 'style', 'appearance', 'obsidian', 'particles'],
      run: runAndFinish(() => {
        void patch?.({ overlayOrbStyle: 'obsidian' })
      })
    },
    ...(includeOpenSettings
      ? [
          {
            id: 'open-settings',
            label: 'Open Settings',
            group: 'Settings' as const,
            icon: 'settings',
            shortcut: settingsShortcut,
            keywords: ['preferences', 'config', 'options'],
            run: runAndFinish(() => openSettingsTab?.())
          },
          {
            id: 'open-shortcuts',
            label: 'Keyboard shortcuts',
            group: 'Settings' as const,
            icon: 'settings',
            keywords: ['keybinds', 'hotkeys', 'mac', 'windows'],
            run: runAndFinish(() => openSettingsTab?.('shortcuts'))
          }
        ]
      : []),
    {
      id: 'open-power-integrations',
      label: 'Power and integrations',
      group: 'Settings',
      icon: 'settings',
      keywords: ['mcp', 'phone', 'qr', 'companion', 'local tools', 'connections'],
      run: () => openSettingsTab?.('connections')
    },
    {
      id: 'open-coach-settings',
      label: 'Coach and media intel settings',
      group: 'Settings',
      icon: 'coach',
      keywords: ['bbc', 'forbes', 'ft', 'reuters', 'bloomberg', 'company intel'],
      run: () => openSettingsTab?.('modes')
    }
  ]

  for (const m of recentMeetings.slice(0, 5)) {
    items.push({
      id: `recent:${m.id}`,
      label: m.title,
      group: 'Recent',
      icon: 'recent',
      keywords: [m.title, m.date ?? ''].filter(Boolean),
      run: runAndFinish(() => {
        if (onOpenMeeting) onOpenMeeting(m.id)
        else onOpenHistory?.()
      })
    })
  }

  return items
}

const EMPTY_COMMANDS: readonly CommandItem[] = []

/**
 * Controller for Cmd+K / Ctrl+K shortcut routing, Coach Edge deeper asks, and command items.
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
    onOpenCoachTool,
    onShortcutOpen,
    onReset,
    buildCommands = true
  } = input

  const [state, dispatch] = useReducer(reduceCommandPalette, INITIAL_COMMAND_PALETTE_STATE)
  const [recentMeetings, setRecentMeetings] = useState<RecentMeetingRef[]>([])

  const callbacksRef = useRef({
    settings,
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
    onOpenCoachTool,
    onShortcutOpen,
    onReset
  })
  callbacksRef.current = {
    settings,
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
    onOpenCoachTool,
    onShortcutOpen,
    onReset
  }

  // Global Cmd+K (macOS) / Ctrl+K (Windows/Linux) shortcut inside the Metis overlay.
  // Mounts once per disabled state by reading mutable callbacks through callbacksRef.
  useEffect(() => {
    if (disabled || typeof window === 'undefined') return
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        const target = e.target as HTMLElement | null
        if (target?.dataset?.shortcutRecorder === 'true') return
        e.preventDefault()
        const cbs = callbacksRef.current
        if (cbs.minimized) cbs.unminimize()
        cbs.revealOverlay?.()
        if (cbs.onShortcutOpen) {
          cbs.onShortcutOpen()
        } else {
          dispatch({ type: 'toggle' })
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [disabled])

  // Lazily refresh recent meetings when standalone palette opens.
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
    const cbs = callbacksRef.current
    const current = cbs.settings?.companyIntelSources ?? {}
    await Promise.resolve(
      cbs.patch({
        companyIntelSources: {
          ...current,
          'gdelt-news': true,
          'publisher-feeds': true
        }
      })
    )
  }, [])

  const pinToScratchpad = useCallback((text: string): void => {
    appendLocalScratchpad(text)
  }, [])

  const askDeeperFromCue = useCallback((cue: CoachCue): void => {
    const cbs = callbacksRef.current
    if (cbs.minimized) cbs.unminimize()
    dispatch({ type: 'close' })
    cbs.submitAsk(buildCueDeeperPrompt(cue))
  }, [])

  const hasOpenMeeting = Boolean(onOpenMeeting)
  const hasOpenCoachTool = Boolean(onOpenCoachTool)
  const hasReset = Boolean(onReset)

  const commands = useMemo<readonly CommandItem[]>(() => {
    if (!buildCommands) return EMPTY_COMMANDS
    return buildQuickCommands({
      settings,
      listening,
      recentMeetings,
      afterRun: () => dispatch({ type: 'close' }),
      toggleListen: () => callbacksRef.current.toggleListen(),
      capture: () => callbacksRef.current.capture(),
      onQuickAction: (kind) => callbacksRef.current.onQuickAction(kind),
      openIntelligenceDashboard: () => callbacksRef.current.openIntelligenceDashboard(),
      onOpenHistory: () => callbacksRef.current.onBarHistory(),
      openSettingsTab: (tab, notice) => {
        dispatch({ type: 'close' })
        callbacksRef.current.openSettings(tab, notice)
      },
      onToggleStealth: () => callbacksRef.current.onToggleStealth(),
      patch: (p) => callbacksRef.current.patch(p),
      onOpenMeeting: hasOpenMeeting ? (file) => callbacksRef.current.onOpenMeeting?.(file) : undefined,
      onOpenCoachTool: hasOpenCoachTool
        ? (tool, company) => callbacksRef.current.onOpenCoachTool?.(tool, company)
        : undefined,
      onEnterPrepFallback: () => dispatch({ type: 'enter-prep', company: '' }),
      onReset: hasReset ? () => callbacksRef.current.onReset?.() : undefined
    })
  }, [buildCommands, hasOpenCoachTool, hasOpenMeeting, hasReset, listening, recentMeetings, settings])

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
