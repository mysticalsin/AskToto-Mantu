import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { elementsOf, mountComponent, textOf, type El } from '../../test-helpers/hook-runtime'
import { ToggleRow } from '../../ui/Toggle'
import { CoachTab } from './CoachTab'
import { LiveCoachSection } from './LiveCoachSection'

const org = vi.hoisted(() => ({ off: false }))

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)
vi.mock('../../lib/live-coach/use-org-coaching', () => ({ useOrgCoachingOff: () => org.off }))
vi.mock('../../lib/live-coach/use-coach-sources-list', () => ({ useCoachSourcesList: () => [] }))
vi.mock('../../lib/live-coach/use-company-intel-sources', () => ({ useCompanyIntelSources: () => [] }))

afterEach(() => {
  org.off = false
})

function settings(): PublicSettings {
  return { liveCoach: false, liveCoachIntensity: 'standard', managedKeys: [] } as unknown as PublicSettings
}

function view(mounted: ReturnType<typeof mountComponent>): El {
  const section = mounted.byType(LiveCoachSection)
  expect(section).toHaveLength(1)
  return LiveCoachSection(section[0]!.props) as unknown as El
}

describe('Coach tab consent gate', () => {
  it('blocks the coach until Accept, and Accept is primary while Refuse is secondary', async () => {
    const patch = vi.fn(() => Promise.resolve(settings()))
    const mounted = mountComponent(CoachTab as never, { settings: settings(), patch } as never)
    const toggle = elementsOf(view(mounted)).find((e) => e.type === ToggleRow)
    expect(toggle).toBeDefined()
    toggle!.props.onChange(true)
    await mounted.settle()
    expect(mounted.byType(LiveCoachSection)[0]!.props.asking).toBe(true)
    const buttons = elementsOf(view(mounted)).filter((e) => e.type === 'button')
    expect(buttons.map((b) => textOf(b))).toEqual([
      LIVE_COACH_COPY.consent.accept,
      LIVE_COACH_COPY.consent.refuse
    ])
    const [accept, refuse] = buttons
    expect(accept!.props.className).toMatch(/bg-\[var\(--cl-primary\)\]/)
    expect(refuse!.props.className).not.toMatch(/bg-\[var\(--cl-primary\)\]/)
    expect(refuse!.props.className).toMatch(/border/)
    refuse!.props.onClick()
    await mounted.settle()
    expect(patch).not.toHaveBeenCalled()
    expect(mounted.byType(LiveCoachSection)[0]!.props.asking).toBe(false)
    const again = elementsOf(view(mounted)).find((e) => e.type === ToggleRow)
    again!.props.onChange(true)
    await mounted.settle()
    const acceptAgain = elementsOf(view(mounted)).find(
      (e) => e.type === 'button' && textOf(e) === LIVE_COACH_COPY.consent.accept
    )
    expect(acceptAgain).toBeDefined()
    acceptAgain!.props.onClick()
    await mounted.settle()
    expect(patch).toHaveBeenCalledTimes(1)
    expect(patch).toHaveBeenCalledWith({ liveCoach: true })
    expect(mounted.byType(LiveCoachSection)[0]!.props.asking).toBe(false)
  })
})
