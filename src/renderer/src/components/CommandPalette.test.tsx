import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, DEFAULT_SHORTCUTS, PublicSettingsSchema } from '@shared/ipc'
import { accelLabel } from '../lib/keys'
import { mountComponent, textOf, type Mounted } from '../test-helpers/hook-runtime'
import { CommandsSection, type CommandsSectionProps } from '../features/settings/CommandsSection'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

let mountedSection: Mounted<CommandsSectionProps> | null = null

beforeEach(() => {
  mountedSection = null
})

afterEach(() => {
  mountedSection?.unmount()
  vi.unstubAllGlobals()
})

function makeSettings(overrides: Record<string, unknown> = {}) {
  return PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: true,
    providerReady: true,
    visionReady: true,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '',
    ...overrides
  })
}

describe('Settings CommandsSection', () => {
  it('routes whatnext, connections, recent meeting review, and prep <company> cleanly without floating backdrop', async () => {
    const onQuickAction = vi.fn()
    const onJumpTab = vi.fn()
    const onOpenMeeting = vi.fn()
    const onOpenCoachTool = vi.fn()
    const onOpenHistory = vi.fn()
    const onClose = vi.fn()
    const onReset = vi.fn()
    const importAudioPick = vi.fn(async () => ({
      files: [{ token: 'audio-file-1', name: 'call.mp3', sizeBytes: 1024, mtimeMs: 1 }]
    }))
    const importAudioStartBatch = vi.fn(async () => [])
    vi.stubGlobal('window', {
      toto: { importAudioPick, importAudioStartBatch }
    })

    const settings = makeSettings()
    mountedSection = mountComponent(CommandsSection, {
      settings,
      patch: async () => settings,
      onClose,
      onJumpTab,
      onQuickAction,
      onOpenMeeting,
      onOpenCoachTool,
      onOpenHistory,
      onReset,
      initialRecentMeetings: [{ id: 'airbus-q4.md', title: 'Airbus Q4 Steering', date: '2026-12-01' }]
    })

    // Zero floating backdrop or dialog
    expect(mountedSection.all().some((e) => e.props.role === 'dialog')).toBe(false)
    expect(mountedSection.one((e) => 'data-quick-commands' in e.props, 'quick commands')).toBeDefined()
    expect(mountedSection.all().some((e) => e.props['data-command-id'] === 'coach-demo')).toBe(false)
    expect(mountedSection.one((e) => e.props['data-command-id'] === 'prep-company', 'prep-company')).toBeDefined()

    // P2 #19: shortcut badges match DEFAULT_SHORTCUTS
    const listenRow = mountedSection.one((e) => e.props['data-command-id'] === 'toggle-listen', 'toggle-listen')
    expect(textOf(listenRow)).toContain(accelLabel(DEFAULT_SHORTCUTS['toggle-listen']))
    const captureRow = mountedSection.one((e) => e.props['data-command-id'] === 'capture-screen', 'capture-screen')
    expect(textOf(captureRow)).toContain(accelLabel(DEFAULT_SHORTCUTS.capture))
    const resetRow = mountedSection.one((e) => e.props['data-command-id'] === 'reset-session', 'reset-session')
    expect(textOf(resetRow)).toContain(accelLabel(DEFAULT_SHORTCUTS.reset))

    // P0 #3: What should I say next calls onQuickAction('whatnext')
    const whatNextRow = mountedSection.one((e) => e.props['data-command-id'] === 'ask-what-next', 'ask-what-next')
    whatNextRow.props.onClick()
    expect(onQuickAction).toHaveBeenCalledWith('whatnext')
    expect(onClose).toHaveBeenCalled()

    // P1 #12: Power and integrations jumps to connections (not intelligence)
    const powerRow = mountedSection.one(
      (e) => e.props['data-command-id'] === 'open-power-integrations',
      'open-power-integrations'
    )
    powerRow.props.onClick()
    expect(onJumpTab).toHaveBeenCalledWith('connections', undefined)

    // P1 #11: Recent meeting calls onOpenMeeting(id) directly
    const recentRow = mountedSection.one((e) => e.props['data-command-id'] === 'recent:airbus-q4.md', 'recent meeting')
    recentRow.props.onClick()
    expect(onOpenMeeting).toHaveBeenCalledWith('airbus-q4.md')

    // P0 #4: Import meeting audio consumes picked tokens and navigates to History
    const importRow = mountedSection.one((e) => e.props['data-command-id'] === 'import-audio', 'import-audio')
    importRow.props.onClick()
    await Promise.resolve()
    await Promise.resolve()
    expect(importAudioPick).toHaveBeenCalledTimes(1)
    expect(importAudioStartBatch).toHaveBeenCalledWith(['tok_01234567890123456789'])
    expect(onOpenHistory).toHaveBeenCalledTimes(1)

    // Typing `prep Airbus` promotes Prep brief and routes straight to Right-Side Coach Edge
    const searchInput = mountedSection.one((e) => e.type === 'input', 'search input')
    searchInput.props.onChange({ target: { value: 'prep Airbus' } })
    await mountedSection.settle()
    const prepOption = mountedSection.one((e) => e.props['data-command-id'] === 'dynamic-prep:airbus', 'dynamic prep')
    expect(textOf(prepOption)).toContain('Prep brief for "Airbus"')
    onClose.mockClear()
    mountedSection
      .one((e) => e.type === 'input', 'search input')
      .props.onKeyDown({
        key: 'Enter',
        preventDefault: vi.fn()
      })
    expect(onOpenCoachTool).toHaveBeenCalledWith('prep', 'Airbus')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
