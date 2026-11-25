import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { INTEL_SOURCES } from '@shared/live-coach/company-intel'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { deferred, mountComponent, type El } from '../../test-helpers/hook-runtime'
import { Toggle, ToggleRow } from '../../ui/Toggle'
import { CompanyIntelSection, CompanyIntelTest, withCatalogue } from './CompanyIntelSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function setup(sourcesSetting: Record<string, boolean> = {}, over: Partial<PublicSettings> = {}) {
  const patch = vi.fn()
  const settings = { liveCoach: true, companyIntelSources: sourcesSetting, managedKeys: [], ...over } as unknown as PublicSettings
  const mounted = mountComponent(CompanyIntelSection as never, { sources: null, settings, patch } as never)
  return { patch, toggles: mounted.byType(ToggleRow), text: mounted.text() }
}

/** The name a switch exposes: the button's aria-label, after the row has handed its props to the control. */
function switchName(row: El): string {
  const toggle = mountComponent(ToggleRow as never, row.props).one((e) => e.type === Toggle, 'toggle')
  return String(mountComponent(Toggle as never, toggle.props).one((e) => e.props.role === 'switch', 'switch').props['aria-label'])
}

describe('Coach tab, Company intel', () => {
  it('lists every source with its tier label, all switches off by default', () => {
    const { toggles, text } = setup()
    expect(toggles).toHaveLength(INTEL_SOURCES.length)
    for (const t of toggles) expect((t.props as { on: boolean }).on).toBe(false)
    for (const label of Object.values(LIVE_COACH_COPY.intel.tiers)) expect(text).toContain(label)
    expect(text).toContain('SEC filings (EDGAR)')
  })
  it('a slot that needs a key cannot be switched on', () => {
    const { toggles } = setup()
    const slots = INTEL_SOURCES.map((s, i) => [s, toggles[i]!] as const).filter(([s]) => s.slot)
    expect(slots.length).toBeGreaterThan(0)
    for (const [, t] of slots) expect((t.props as { disabled: boolean }).disabled).toBe(true)
  })
  it('switching one on saves only that source, keeping the others', () => {
    const { toggles, patch } = setup({ wikipedia: true })
    const i = INTEL_SOURCES.findIndex((s) => s.id === 'gdelt-news')
    ;(toggles[i]!.props as { onChange(on: boolean): void }).onChange(true)
    expect(patch).toHaveBeenCalledWith({ companyIntelSources: { wikipedia: true, 'gdelt-news': true } })
  })
  it('says the coach is off when it is, and a managed key locks the switches', () => {
    expect(setup({}, { liveCoach: false }).text).toContain(LIVE_COACH_COPY.intel.coachOff)
    const locked = setup({}, { managedKeys: ['companyIntelSources'] } as never)
    for (const t of locked.toggles) expect((t.props as { disabled: boolean }).disabled).toBe(true)
  })
  it('keeps showing the catalogue when main has not answered', () => {
    expect(withCatalogue(null).map((s) => s.id)).toEqual(INTEL_SOURCES.map((s) => s.id))
    expect(typeof CompanyIntelTest).toBe('function')
  })
  it('gives every switch its own name, and that name includes the source', () => {
    const names = setup().toggles.map(switchName)
    const copy = LIVE_COACH_COPY.intel
    expect(new Set(names).size).toBe(INTEL_SOURCES.length)
    expect(names).toEqual(INTEL_SOURCES.map((s) => `${s.label}: ${copy.switchLabel}`))
  })
  it('stale settings echo keeps an unconfirmed source when a third toggle is clicked', () => {
    const patch = vi.fn()
    const base = {
      liveCoach: true,
      companyIntelSources: {} as Record<string, boolean>,
      managedKeys: [],
    } as unknown as PublicSettings
    const mounted = mountComponent(CompanyIntelSection as never, { sources: null, settings: base, patch } as never)
    const click = (id: string): void => {
      const row = mounted.byType(ToggleRow)
      const i = INTEL_SOURCES.findIndex((s) => s.id === id)
      ;(row[i]!.props as { onChange(on: boolean): void }).onChange(true)
    }
    click('wikipedia')
    click('crunchbase')
    mounted.update({
      settings: { ...base, companyIntelSources: { wikipedia: true } } as PublicSettings,
    })
    click('gdelt-news')
    expect(patch).toHaveBeenLastCalledWith({
      companyIntelSources: { wikipedia: true, crunchbase: true, 'gdelt-news': true },
    })
  })
  it('two quick clicks set Wikipedia and Crunchbase, and nothing else', () => {
    const { toggles, patch } = setup()
    const click = (id: string): void => {
      const i = INTEL_SOURCES.findIndex((s) => s.id === id)
      ;(toggles[i]!.props as { onChange(on: boolean): void }).onChange(true)
    }
    click('wikipedia')
    click('crunchbase')
    expect(patch).toHaveBeenLastCalledWith({ companyIntelSources: { wikipedia: true, crunchbase: true } })
    expect(Object.keys((patch.mock.calls.at(-1)?.[0] as { companyIntelSources: Record<string, boolean> }).companyIntelSources).sort()).toEqual(['crunchbase', 'wikipedia'])
  })
  it('rejected save clears pending so the switch matches saved settings', async () => {
    const patch = vi.fn(() => Promise.reject(new Error('write failed')))
    const settings = {
      liveCoach: true,
      companyIntelSources: { wikipedia: true } as Record<string, boolean>,
      managedKeys: [],
    } as unknown as PublicSettings
    const mounted = mountComponent(CompanyIntelSection as never, { sources: null, settings, patch } as never)
    const i = INTEL_SOURCES.findIndex((s) => s.id === 'wikipedia')
    ;(mounted.byType(ToggleRow)[i]!.props as { onChange(on: boolean): void }).onChange(false)
    await mounted.settle()
    const row = mounted.byType(ToggleRow)[i]!
    expect((row.props as { on: boolean }).on).toBe(true)
  })
  it('rapid on off on with stale echoes leaves the switch on and the last save on', async () => {
    const saves: ReturnType<typeof deferred<void>>[] = []
    const patch = vi.fn(() => {
      const d = deferred<void>()
      saves.push(d)
      return d.promise
    })
    const base = {
      liveCoach: true,
      companyIntelSources: {} as Record<string, boolean>,
      managedKeys: [],
    } as unknown as PublicSettings
    const mounted = mountComponent(CompanyIntelSection as never, { sources: null, settings: base, patch } as never)
    const wiki = (on: boolean): void => {
      const i = INTEL_SOURCES.findIndex((s) => s.id === 'wikipedia')
      ;(mounted.byType(ToggleRow)[i]!.props as { onChange(on: boolean): void }).onChange(on)
    }
    wiki(true)
    wiki(false)
    wiki(true)
    mounted.update({
      settings: { ...base, companyIntelSources: { wikipedia: true } } as PublicSettings,
    })
    saves[0]!.resolve()
    await mounted.settle()
    mounted.update({
      settings: { ...base, companyIntelSources: {} } as PublicSettings,
    })
    saves[1]!.resolve()
    await mounted.settle()
    const gdelt = INTEL_SOURCES.findIndex((s) => s.id === 'gdelt-news')
    ;(mounted.byType(ToggleRow)[gdelt]!.props as { onChange(on: boolean): void }).onChange(true)
    const wikiRow = mounted.byType(ToggleRow)[INTEL_SOURCES.findIndex((s) => s.id === 'wikipedia')]!
    expect((wikiRow.props as { on: boolean }).on).toBe(true)
    expect(patch).toHaveBeenLastCalledWith({
      companyIntelSources: { wikipedia: true, 'gdelt-news': true },
    })
  })
  it('shows the timeout line and clears the busy line when the lookup never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const intelTest = vi.fn(() => new Promise(() => undefined))
    vi.stubGlobal('window', { toto: { liveCoach: { intelTest } } })
    const m = mountComponent(CompanyIntelTest as never, {} as never)
    m.one((e) => e.type === 'input', 'company').props.onChange({ target: { value: 'Microsoft' } })
    await m.settle()
    m.one((e) => e.type === 'button', 'show the brief').props.onClick()
    await m.settle()
    expect(m.text()).toContain(LIVE_COACH_COPY.intel.testing)
    await vi.advanceTimersByTimeAsync(19_999)
    await m.settle()
    expect(m.text()).toContain(LIVE_COACH_COPY.intel.testing)
    expect(m.text()).not.toContain('Took too long. Try again.')
    await vi.advanceTimersByTimeAsync(1)
    await m.settle()
    expect(m.text()).toContain('Took too long. Try again.')
    expect(m.text()).not.toContain(LIVE_COACH_COPY.intel.testing)
    expect(LIVE_COACH_COPY.intel.testTimeout).toBe('Took too long. Try again.')
    expect(intelTest).toHaveBeenCalledWith('Microsoft')
  })
})
