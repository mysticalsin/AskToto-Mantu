import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { CoachConsentGate, GATE_BUTTON } from '../../components/live-coach/CoachConsentGate'
import { elementsOf, mountComponent, textOf, type El } from '../../test-helpers/hook-runtime'
import { ToggleRow } from '../../ui/Toggle'
import { CoachTab } from './CoachTab'
import { CoachSourcesSection } from './CoachSourcesSection'
import { CompanyIntelSection } from './CompanyIntelSection'
import { LiveCoachSection } from './LiveCoachSection'

const org = vi.hoisted(() => ({ off: false }))

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)
vi.mock('../../lib/live-coach/use-org-coaching', () => ({ useOrgCoachingOff: () => org.off }))

afterEach(() => {
  org.off = false
})

function coachSettings(over: Record<string, unknown> = {}): PublicSettings {
  return {
    liveCoach: false,
    liveCoachIntensity: 'standard',
    managedKeys: [],
    ...over
  } as unknown as PublicSettings
}

function sectionProps(mounted: ReturnType<typeof mountComponent>): El {
  const found = mounted.byType(LiveCoachSection)
  expect(found).toHaveLength(1)
  return found[0]!
}

function coachView(mounted: ReturnType<typeof mountComponent>): El {
  return LiveCoachSection(sectionProps(mounted).props) as unknown as El
}

function coachToggle(view: El): El {
  const toggle = elementsOf(view).find((e) => e.type === ToggleRow)
  expect(toggle).toBeDefined()
  return toggle as El
}

function consentOpen(view: El): boolean {
  return elementsOf(view).some((e) => e.props['data-coach-consent'] !== undefined)
}

async function openQuestion(mounted: ReturnType<typeof mountComponent>): Promise<void> {
  coachToggle(coachView(mounted)).props.onChange(true)
  await mounted.settle()
  expect(sectionProps(mounted).props.asking).toBe(true)
  expect(consentOpen(coachView(mounted))).toBe(true)
}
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

  it('hides the consent question when the switch goes off while it is open', async () => {
    const patch = vi.fn(() => Promise.resolve(coachSettings()))
    const mounted = mountComponent(CoachTab as never, { settings: coachSettings(), patch } as never)
    await openQuestion(mounted)
    coachToggle(coachView(mounted)).props.onChange(false)
    await mounted.settle()
    expect(sectionProps(mounted).props.asking).toBe(false)
    expect(consentOpen(coachView(mounted))).toBe(false)
    expect(patch).not.toHaveBeenCalled()
  })

  it('hides the consent question when the organisation turns coaching off', async () => {
    const patch = vi.fn(() => Promise.resolve(coachSettings()))
    const settings = coachSettings()
    const mounted = mountComponent(CoachTab as never, { settings, patch } as never)
    await openQuestion(mounted)
    org.off = true
    mounted.update({ settings })
    await mounted.settle()
    expect(sectionProps(mounted).props.orgCoachingOff).toBe(true)
    expect(sectionProps(mounted).props.asking).toBe(false)
    expect(consentOpen(coachView(mounted))).toBe(false)
    expect(patch).not.toHaveBeenCalled()
    org.off = false
    mounted.update({ settings })
    await mounted.settle()
    expect(sectionProps(mounted).props.asking).toBe(false)
    expect(consentOpen(coachView(mounted))).toBe(false)
  })

  it('hides the consent question when IT locks live coach while it is open', async () => {
    const patch = vi.fn(() => Promise.resolve(coachSettings()))
    const mounted = mountComponent(CoachTab as never, { settings: coachSettings(), patch } as never)
    await openQuestion(mounted)
    mounted.update({ settings: coachSettings({ managedKeys: ['liveCoach'] }) })
    await mounted.settle()
    expect(sectionProps(mounted).props.asking).toBe(false)
    expect(consentOpen(coachView(mounted))).toBe(false)
    expect(patch).not.toHaveBeenCalled()
  })

  it('clears the consent question when live coach is already on', async () => {
    const patch = vi.fn(() => Promise.resolve(coachSettings()))
    const mounted = mountComponent(CoachTab as never, { settings: coachSettings(), patch } as never)
    await openQuestion(mounted)
    mounted.update({ settings: coachSettings({ liveCoach: true }) })
    await mounted.settle()
    expect(sectionProps(mounted).props.asking).toBe(false)
    expect(consentOpen(coachView(mounted))).toBe(false)
  })

  it('clears the consent question when a save turns live coach off', async () => {
    const patch = vi.fn(() => Promise.resolve(coachSettings()))
    const mounted = mountComponent(CoachTab as never, { settings: coachSettings(), patch } as never)
    await openQuestion(mounted)
    sectionProps(mounted).props.patch({ liveCoach: false })
    await mounted.settle()
    expect(sectionProps(mounted).props.asking).toBe(false)
    expect(consentOpen(coachView(mounted))).toBe(false)
    expect(patch).toHaveBeenCalledWith({ liveCoach: false })
  })

  it('turns live coach on only when Accept is chosen', async () => {
    const patch = vi.fn(() => Promise.resolve(coachSettings({ liveCoach: true })))
    const mounted = mountComponent(CoachTab as never, { settings: coachSettings(), patch } as never)
    await openQuestion(mounted)
    const accept = elementsOf(coachView(mounted)).find(
      (e) => e.type === 'button' && textOf(e) === LIVE_COACH_COPY.consent.accept
    )
    expect(accept).toBeDefined()
    accept!.props.onClick()
    await mounted.settle()
    expect(patch).toHaveBeenCalledWith({ liveCoach: true })
    expect(sectionProps(mounted).props.asking).toBe(false)
  })

  it('keeps the consent question when a different setting is managed or saved', async () => {
    const patch = vi.fn(() => Promise.resolve(coachSettings()))
    const mounted = mountComponent(CoachTab as never, { settings: coachSettings(), patch } as never)
    await openQuestion(mounted)
    mounted.update({ settings: coachSettings({ managedKeys: ['liveCoachIntensity'] }) })
    await mounted.settle()
    expect(sectionProps(mounted).props.asking).toBe(true)
    expect(consentOpen(coachView(mounted))).toBe(true)
    const buttons = elementsOf(coachView(mounted)).filter((e) => e.type === 'button')
    const gate = elementsOf(CoachConsentGate({ onAccept: () => undefined, onRefuse: () => undefined })).filter(
      (entry) => entry.type === 'button'
    )
    expect(buttons.map((button) => button.props.className)).toEqual([
      gate[0]?.props.className,
      gate[0]?.props.className
    ])
    expect(gate[0]?.props.className).toBe(GATE_BUTTON)
    sectionProps(mounted).props.patch({ liveCoachIntensity: 'calm' })
    await mounted.settle()
    expect(sectionProps(mounted).props.asking).toBe(true)
    expect(patch).toHaveBeenCalledWith({ liveCoachIntensity: 'calm' })
  })

  it('drops the consent question on Refuse and saves nothing', async () => {
    const patch = vi.fn(() => Promise.resolve(coachSettings()))
    const mounted = mountComponent(CoachTab as never, { settings: coachSettings(), patch } as never)
    await openQuestion(mounted)
    const refuse = elementsOf(coachView(mounted)).find(
      (e) => e.type === 'button' && textOf(e) === LIVE_COACH_COPY.consent.refuse
    )
    expect(refuse).toBeDefined()
    refuse!.props.onClick()
    await mounted.settle()
    expect(patch).not.toHaveBeenCalled()
    expect(sectionProps(mounted).props.asking).toBe(false)
    expect(consentOpen(coachView(mounted))).toBe(false)
  })
})