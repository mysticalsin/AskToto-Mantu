import { describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { mountComponent } from '../../test-helpers/hook-runtime'
import { CoachTab } from './CoachTab'
import { ConnectionsLinkRow } from './connections/ConnectionsTab'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)
vi.mock('../../lib/live-coach/use-org-coaching', () => ({ useOrgCoachingOff: () => false }))
vi.mock('../../lib/live-coach/use-company-intel-sources', () => ({ useCompanyIntelSources: () => [] }))

function settings(): PublicSettings {
  return {
    liveCoach: false,
    liveCoachIntensity: 'standard',
    managedKeys: [],
    liveCoachSources: {}
  } as unknown as PublicSettings
}

describe('CoachSourcesSection', () => {
  it('opens Connections from the coach tab and keeps no source switches', () => {
    const onOpenConnections = vi.fn()
    const patch = vi.fn(() => Promise.resolve(settings()))
    const mounted = mountComponent(CoachTab as never, {
      settings: settings(),
      patch,
      onOpenConnections
    } as never)
    expect(mounted.byType(ConnectionsLinkRow)).toHaveLength(1)
    const names = mounted.all().map((el) => (typeof el.type === 'function' ? el.type.name : el.type))
    expect(names.filter((name) => name === 'CoachSourcesSection')).toHaveLength(0)
    expect(mounted.text()).not.toContain('Let the coach use this')
    const link = mountComponent(
      ConnectionsLinkRow as never,
      mounted.byType(ConnectionsLinkRow)[0]!.props as never
    )
    const button = link.one((el) => el.props['data-connections-link'] !== undefined, 'connections link')
    expect(button.props.disabled).toBe(false)
    button.props.onClick()
    expect(onOpenConnections).toHaveBeenCalledTimes(1)
    expect(link.text()).not.toContain('Let the coach use this')
  })
})
