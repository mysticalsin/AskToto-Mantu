import { describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { mountComponent } from '../../test-helpers/hook-runtime'
import { CoachTab } from './CoachTab'
import { CoachSourcesSection } from './CoachSourcesSection'
import { CompanyIntelSection } from './CompanyIntelSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)
vi.mock('../../lib/live-coach/use-org-coaching', () => ({ useOrgCoachingOff: () => false }))
vi.mock('../../lib/live-coach/use-coach-sources-list', () => ({ useCoachSourcesList: () => [] }))
vi.mock('../../lib/live-coach/use-company-intel-sources', () => ({ useCompanyIntelSources: () => [] }))

describe('CoachTab', () => {
  it('forwards the settings save promise from company intel patch', async () => {
    const fail = new Error('write failed')
    const patch = vi.fn(() => Promise.reject(fail))
    const settings = {
      liveCoach: true,
      companyIntelSources: {},
      managedKeys: [],
    } as unknown as PublicSettings
    const mounted = mountComponent(CoachTab as never, { settings, patch } as never)
    const intel = mounted.byType(CompanyIntelSection)
    expect(intel).toHaveLength(1)
    const write = intel[0]!.props.patch({ companyIntelSources: { wikipedia: true } })
    expect(write).toBeInstanceOf(Promise)
    await expect(write).rejects.toBe(fail)
    expect(patch).toHaveBeenCalledWith({ companyIntelSources: { wikipedia: true } })
  })
  it('forwards the settings save promise from coach sources patch', async () => {
    const fail = new Error('write failed')
    const patch = vi.fn(() => Promise.reject(fail))
    const settings = {
      liveCoach: true,
      liveCoachSources: {},
      managedKeys: [],
    } as unknown as PublicSettings
    const mounted = mountComponent(CoachTab as never, { settings, patch } as never)
    const section = mounted.byType(CoachSourcesSection)
    expect(section).toHaveLength(1)
    const write = section[0]!.props.patch({ liveCoachSources: { clickup: true } })
    expect(write).toBeInstanceOf(Promise)
    await expect(write).rejects.toBe(fail)
    expect(patch).toHaveBeenCalledWith({ liveCoachSources: { clickup: true } })
  })
})