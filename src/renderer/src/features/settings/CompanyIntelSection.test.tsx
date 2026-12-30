import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { INTEL_SOURCES, type IntelTestReply } from '@shared/live-coach/company-intel'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { deferred, mountComponent, textOf, type El } from '../../test-helpers/hook-runtime'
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
  const settings = {
    liveCoach: true,
    companyIntelSources: sourcesSetting,
    managedKeys: [],
    ...over
  } as unknown as PublicSettings
  const mounted = mountComponent(CompanyIntelSection as never, { sources: null, settings, patch } as never)
  return { patch, toggles: mounted.byType(ToggleRow), text: mounted.text() }
}

/** The name a switch exposes: the button's aria-label, after the row has handed its props to the control. */
function switchName(row: El): string {
  const toggle = mountComponent(ToggleRow as never, row.props).one((e) => e.type === Toggle, 'toggle')
  return String(
    mountComponent(Toggle as never, toggle.props).one((e) => e.props.role === 'switch', 'switch').props['aria-label']
  )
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
      managedKeys: []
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
      settings: { ...base, companyIntelSources: { wikipedia: true } } as PublicSettings
    })
    click('gdelt-news')
    expect(patch).toHaveBeenLastCalledWith({
      companyIntelSources: { wikipedia: true, crunchbase: true, 'gdelt-news': true }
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
    expect(
      Object.keys(
        (patch.mock.calls.at(-1)?.[0] as { companyIntelSources: Record<string, boolean> }).companyIntelSources
      ).sort()
    ).toEqual(['crunchbase', 'wikipedia'])
  })
  it('rejected save clears pending so the switch matches saved settings', async () => {
    const patch = vi.fn(() => Promise.reject(new Error('write failed')))
    const settings = {
      liveCoach: true,
      companyIntelSources: { wikipedia: true } as Record<string, boolean>,
      managedKeys: []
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
      managedKeys: []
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
      settings: { ...base, companyIntelSources: { wikipedia: true } } as PublicSettings
    })
    saves[0]!.resolve()
    await mounted.settle()
    mounted.update({
      settings: { ...base, companyIntelSources: {} } as PublicSettings
    })
    saves[1]!.resolve()
    await mounted.settle()
    const gdelt = INTEL_SOURCES.findIndex((s) => s.id === 'gdelt-news')
    ;(mounted.byType(ToggleRow)[gdelt]!.props as { onChange(on: boolean): void }).onChange(true)
    const wikiRow = mounted.byType(ToggleRow)[INTEL_SOURCES.findIndex((s) => s.id === 'wikipedia')]!
    expect((wikiRow.props as { on: boolean }).on).toBe(true)
    expect(patch).toHaveBeenLastCalledWith({
      companyIntelSources: { wikipedia: true, 'gdelt-news': true }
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
  it('shows the major media outlet strip under news sources only', () => {
    const patch = vi.fn()
    const settings = { liveCoach: true, companyIntelSources: {}, managedKeys: [] } as unknown as PublicSettings
    const m = mountComponent(CompanyIntelSection as never, { sources: null, settings, patch } as never)
    const strips = m.all().filter((e) => typeof e.props['data-intel-outlets'] === 'string')
    expect(strips.map((e) => e.props['data-intel-outlets'])).toEqual(['gdelt-news', 'publisher-feeds'])
    for (const s of strips) {
      expect(textOf(s)).toContain('BBC · Forbes · Reuters · Bloomberg')
      expect(textOf(s)).toContain('CNBC · TechCrunch')
    }
    m.unmount()
  })
  it('renders verified clickable citation links in CompanyIntelTest results', async () => {
    const intelTest = vi.fn(async () => ({
      kind: 'ready' as const,
      brief: {
        company: 'Airbus',
        generatedAtMs: 1,
        bullets: [
          {
            text: 'Airbus wins 50-jet order',
            tip: 'Reference fleet growth',
            sourceId: 'gdelt-news',
            sourceName: 'BBC',
            date: '2026-12-08',
            url: 'https://www.bbc.com/news/airbus'
          }
        ]
      }
    }))
    vi.stubGlobal('window', { toto: { liveCoach: { intelTest } } })
    const m = mountComponent(CompanyIntelTest as never, {} as never)
    m.one((e) => e.type === 'input', 'company').props.onChange({ target: { value: 'Airbus' } })
    await m.settle()
    m.one((e) => e.type === 'button', 'show the brief').props.onClick()
    await m.settle()
    const links = m.all().filter((e) => e.type === 'a' && e.props['data-intel-citation-link'])
    expect(links).toHaveLength(1)
    expect(links[0]?.props.href).toBe('https://www.bbc.com/news/airbus')
    expect(links[0]?.props.target).toBe('_blank')
    expect(textOf(links[0]!)).toContain('BBC, 8 Dec')
    m.unmount()
  })
})

const LATE_BULLET = 'Late bullet'

function lateReply(): IntelTestReply {
  return {
    kind: 'ready',
    brief: {
      company: 'Example Co',
      generatedAtMs: 1,
      bullets: [
        {
          text: LATE_BULLET,
          tip: 'Say hello',
          sourceId: 'example',
          sourceName: 'Example',
          date: '2026-11-01',
          url: 'https://example.com/late'
        }
      ]
    }
  }
}

async function startCompanyLookup(company = 'Example Co'): Promise<{
  m: ReturnType<typeof mountComponent>
  pending: ReturnType<typeof deferred<IntelTestReply>>
}> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const pending = deferred<IntelTestReply>()
  vi.stubGlobal('window', {
    toto: { liveCoach: { intelTest: () => pending.promise } }
  })
  const m = mountComponent(CompanyIntelTest as never, {} as never)
  m.one((e) => e.type === 'input', 'company').props.onChange({ target: { value: company } })
  await m.settle()
  m.one((e) => e.type === 'button', 'show the brief').props.onClick()
  await m.settle()
  return { m, pending }
}

describe('Company intel test timing', () => {
  it('keeps the timeout line when the lookup answers after the page gave up', async () => {
    const { m, pending } = await startCompanyLookup()
    await vi.advanceTimersByTimeAsync(20_000)
    await m.settle()
    expect(m.text()).toContain(LIVE_COACH_COPY.intel.testTimeout)
    pending.resolve(lateReply())
    await m.settle()
    expect(m.text()).toContain(LIVE_COACH_COPY.intel.testTimeout)
    expect(m.text()).not.toContain(LATE_BULLET)
    expect(m.text()).not.toContain(LIVE_COACH_COPY.intel.testing)
  })

  it('clears the pending timer when the page closes and ignores a late reply', async () => {
    const { m, pending } = await startCompanyLookup()
    const clear = vi.spyOn(globalThis, 'clearTimeout')
    try {
      m.unmount()
      expect(clear).toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
      pending.resolve(lateReply())
      await vi.advanceTimersByTimeAsync(20_000)
      await m.settle()
    } finally {
      clear.mockRestore()
    }
  })

  it('announces the busy line and the timeout line', async () => {
    const { m } = await startCompanyLookup()
    const busy = m.all().find((e) => e.type === 'p' && textOf(e).includes(LIVE_COACH_COPY.intel.testing))
    expect(busy?.props['aria-live']).toBe('polite')
    expect(busy?.props.role).toBe('status')
    await vi.advanceTimersByTimeAsync(20_000)
    await m.settle()
    const slow = m.all().find((e) => e.type === 'p' && textOf(e).includes(LIVE_COACH_COPY.intel.testTimeout))
    expect(slow?.props['aria-live']).toBe('polite')
    expect(slow?.props.role).toBe('status')
    const stillBusy = m.all().some((e) => e.type === 'p' && textOf(e).includes(LIVE_COACH_COPY.intel.testing))
    expect(stillBusy).toBe(false)
  })

  it('clears the timeout line when the company name is edited', async () => {
    const { m, pending } = await startCompanyLookup()
    await vi.advanceTimersByTimeAsync(20_000)
    await m.settle()
    expect(m.text()).toContain(LIVE_COACH_COPY.intel.testTimeout)
    const input = m.one((e) => e.type === 'input', 'company')
    input.props.onChange({ target: { value: '' } })
    await m.settle()
    expect(m.one((e) => e.type === 'input', 'company').props.value).toBe('')
    expect(m.text()).not.toContain(LIVE_COACH_COPY.intel.testTimeout)
    await vi.advanceTimersByTimeAsync(20_000)
    await m.settle()
    pending.resolve(lateReply())
    await m.settle()
    expect(m.text()).not.toContain(LIVE_COACH_COPY.intel.testTimeout)
    expect(m.text()).not.toContain(LATE_BULLET)
  })

  it('clears a shown brief when the company name changes', async () => {
    const { m, pending } = await startCompanyLookup()
    pending.resolve(lateReply())
    await m.settle()
    expect(m.text()).toContain(LATE_BULLET)
    m.one((e) => e.type === 'input', 'company').props.onChange({ target: { value: 'Other Co' } })
    await m.settle()
    expect(m.text()).not.toContain(LATE_BULLET)
    expect(m.one((e) => e.type === 'input', 'company').props.value).toBe('Other Co')
  })

  it('drops a lookup that is still waiting when the company name is edited', async () => {
    const { m, pending } = await startCompanyLookup()
    expect(m.text()).toContain(LIVE_COACH_COPY.intel.testing)
    m.one((e) => e.type === 'input', 'company').props.onChange({ target: { value: 'Other Co' } })
    await m.settle()
    expect(m.text()).not.toContain(LIVE_COACH_COPY.intel.testing)
    await vi.advanceTimersByTimeAsync(20_000)
    await m.settle()
    pending.resolve(lateReply())
    await m.settle()
    expect(m.text()).not.toContain(LIVE_COACH_COPY.intel.testTimeout)
    expect(m.text()).not.toContain(LATE_BULLET)
    expect(m.text()).not.toContain(LIVE_COACH_COPY.intel.testing)
  })
})

describe('Company intel test with sources out of reach', () => {
  it('names them, and does not say that nothing was found', async () => {
    vi.stubGlobal('window', {
      toto: {
        liveCoach: {
          intelTest: async (): Promise<IntelTestReply> => ({ kind: 'empty', brief: null, failed: ['Wikipedia'] })
        }
      }
    })
    const mounted = mountComponent(CompanyIntelTest as never, {} as never)
    const input = mounted.one((e) => e.type === 'input', 'company box')
    ;(input.props.onChange as (e: unknown) => void)({ target: { value: 'Contoso' } })
    await mounted.settle()
    const button = mounted.one((e) => textOf(e) === LIVE_COACH_COPY.intel.testButton && !!e.props.onClick, 'button')
    ;(button.props.onClick as () => void)()
    await mounted.settle()
    expect(mounted.text()).toContain(LIVE_COACH_COPY.intel.testFailed.replace('{sources}', 'Wikipedia'))
    expect(mounted.text()).not.toContain(LIVE_COACH_COPY.intel.testEmpty)
    mounted.unmount()
  })

  it('says that no source could be asked, not that nothing was found', async () => {
    vi.stubGlobal('window', {
      toto: {
        liveCoach: {
          intelTest: async (): Promise<IntelTestReply> => ({ kind: 'empty', brief: null, unasked: true })
        }
      }
    })
    const mounted = mountComponent(CompanyIntelTest as never, {} as never)
    const input = mounted.one((e) => e.type === 'input', 'company box')
    ;(input.props.onChange as (e: unknown) => void)({ target: { value: 'Contoso' } })
    await mounted.settle()
    const button = mounted.one((e) => textOf(e) === LIVE_COACH_COPY.intel.testButton && !!e.props.onClick, 'button')
    ;(button.props.onClick as () => void)()
    await mounted.settle()
    expect(mounted.text()).toContain(LIVE_COACH_COPY.intel.testUnasked)
    expect(mounted.text()).not.toContain(LIVE_COACH_COPY.intel.testEmpty)
    mounted.unmount()
  })
})
