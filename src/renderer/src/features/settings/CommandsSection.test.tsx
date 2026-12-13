import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema } from '@shared/ipc'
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

  it('keeps Settings open when toggling Live Coach, Private View, screen share visibility, or orb style', () => {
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
    expect(patch).toHaveBeenCalledWith({ liveCoach: true })
    expect(patch).toHaveBeenCalledWith({ privateView: true })
    expect(patch).toHaveBeenCalledWith({ overlayOrbStyle: 'glass' })
    expect(patch).toHaveBeenCalledWith({ overlayOrbStyle: 'jakub' })
    expect(patch).toHaveBeenCalledWith({ overlayOrbStyle: 'obsidian' })
    expect(onClose).not.toHaveBeenCalled()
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
