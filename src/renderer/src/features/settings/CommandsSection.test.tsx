import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { NavigationGuardService } from '../../lib/navigation-guard'
import { registerConfirmHost } from '../../ui/confirm-context'
import { mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import { CommandsSection, type CommandsSectionProps } from './CommandsSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

let mounted: Mounted<CommandsSectionProps> | null = null

beforeEach(() => {
  mounted = null
})

afterEach(() => {
  mounted?.unmount()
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

describe('CommandsSection selective close behavior', () => {
  it('opens a Recent meeting directly without calling onClose first', () => {
    const onClose = vi.fn()
    const onOpenMeeting = vi.fn()
    const settings = makeSettings()
    mounted = mountComponent(CommandsSection, {
      settings,
      patch: async () => settings,
      onClose,
      onJumpTab: vi.fn(),
      onOpenMeeting,
      initialRecentMeetings: [{ id: 'steerco.md', title: 'Steerco Sync', date: '2026-12-08' }]
    })

    const recent = mounted.one((el) => el.props['data-command-id'] === 'recent:steerco.md', 'recent row')
    recent.props.onClick()
    expect(onOpenMeeting).toHaveBeenCalledWith('steerco.md')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('asks before a command turns the Live Coach on, and leaves it off after No', async () => {
    let choice: 'cancel' | 'save' = 'cancel'
    const asked: string[] = []
    const unregister = registerConfirmHost({
      request: async (request: { message: string }) => {
        asked.push(request.message)
        return choice
      }
    } as unknown as NavigationGuardService)
    const patch = vi.fn(async () => makeSettings())
    const run = async (settings: ReturnType<typeof makeSettings>): Promise<void> => {
      mounted?.unmount()
      mounted = mountComponent(CommandsSection, { settings, patch, onClose: vi.fn(), onJumpTab: vi.fn() })
      mounted.one((el) => el.props['data-command-id'] === 'toggle-live-coach', 'toggle-live-coach').props.onClick()
      await mounted.settle()
    }
    try {
      await run(makeSettings())
      expect(patch).not.toHaveBeenCalled()
      expect(asked).toEqual([LIVE_COACH_COPY.consent.settingsText])
      choice = 'save'
      await run(makeSettings())
      expect(patch.mock.calls).toEqual([[{ liveCoach: true }]])
      await run(makeSettings({ liveCoach: true }))
      expect(patch.mock.calls.at(-1)).toEqual([{ liveCoach: false }])
      expect(asked).toHaveLength(2)
    } finally {
      unregister()
    }
  })

  it('keeps Settings open when toggling Live Coach, Private View, screen share visibility, or orb style', async () => {
    const onClose = vi.fn()
    const onToggleStealth = vi.fn()
    const settings = makeSettings()
    const patch = vi.fn(async () => settings)
    mounted = mountComponent(CommandsSection, {
      settings,
      patch,
      onClose,
      onJumpTab: vi.fn(),
      onToggleStealth
    })

    for (const id of [
      'toggle-live-coach',
      'toggle-private-view',
      'toggle-stealth',
      'orb-glass',
      'orb-circle',
      'orb-sparkle'
    ]) {
      const row = mounted.one((el) => el.props['data-command-id'] === id, id)
      row.props.onClick()
    }

    expect(onToggleStealth).toHaveBeenCalledTimes(1)
    await mounted.settle()
    expect(patch).toHaveBeenCalledWith({ liveCoach: true })
    expect(patch).toHaveBeenCalledWith({ privateView: true })
    expect(patch).toHaveBeenCalledWith({ overlayOrbStyle: 'glass' })
    expect(patch).toHaveBeenCalledWith({ overlayOrbStyle: 'jakub' })
    expect(patch).toHaveBeenCalledWith({ overlayOrbStyle: 'obsidian' })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('marks the Start listening row as a click that may start listening, never Stop listening', () => {
    const settings = makeSettings()
    const row = (listening: boolean) => {
      mounted?.unmount()
      mounted = mountComponent(CommandsSection, {
        settings,
        patch: async () => settings,
        listening,
        onJumpTab: vi.fn(),
        onToggleListen: vi.fn()
      })
      return mounted.one((el) => el.props['data-command-id'] === 'toggle-listen', 'toggle-listen')
    }
    expect(row(false).props['data-metis-meeting-start']).toBe('')
    expect(row(true).props['data-metis-meeting-start']).toBeUndefined()
  })

  it('leaves Return on Start listening to a click on the marked row, which alone may start listening', async () => {
    const onToggleListen = vi.fn()
    const settings = makeSettings()
    mounted = mountComponent(CommandsSection, {
      settings,
      patch: async () => settings,
      onJumpTab: vi.fn(),
      onToggleListen
    })
    const search = () => mounted!.one((el) => el.type === 'input', 'search box')
    search().props.onChange({ target: { value: 'start listening' } })
    await mounted.settle()
    const row = mounted.one((el) => el.props['data-command-id'] === 'toggle-listen', 'toggle-listen')
    expect(row.props['aria-selected']).toBe(true)

    const focus = vi.fn()
    const preventDefault = vi.fn()
    const querySelector = vi.fn(() => ({ focus }))
    search().props.onKeyDown({ key: 'Enter', preventDefault, currentTarget: { closest: () => ({ querySelector }) } })

    expect(querySelector).toHaveBeenCalledWith('[data-command-id="toggle-listen"]')
    expect(focus).toHaveBeenCalledTimes(1)
    expect(preventDefault).not.toHaveBeenCalled()
    expect(onToggleListen).not.toHaveBeenCalled()
  })

  it('forwards managed notices through onJumpTab(target, notice)', () => {
    const onJumpTab = vi.fn()
    const onClose = vi.fn()
    const settings = makeSettings({ managedKeys: ['liveCoach', 'privateView'] })
    mounted = mountComponent(CommandsSection, {
      settings,
      patch: async () => settings,
      onClose,
      onJumpTab
    })

    mounted.one((el) => el.props['data-command-id'] === 'toggle-live-coach', 'toggle-live-coach').props.onClick()
    expect(onJumpTab).toHaveBeenCalledWith('modes', 'Live Coach is managed by your organization.')
    expect(onClose).not.toHaveBeenCalled()
  })
})
