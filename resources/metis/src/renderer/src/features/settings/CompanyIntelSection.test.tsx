import { describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { INTEL_SOURCES } from '@shared/live-coach/company-intel'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { elementsOf, textOf, type El } from '../../test-helpers/hook-runtime'
import { ToggleRow } from '../../ui/Toggle'
import { CompanyIntelSection, CompanyIntelTest, withCatalogue } from './CompanyIntelSection'

function setup(sourcesSetting: Record<string, boolean> = {}, over: Partial<PublicSettings> = {}) {
  const patch = vi.fn()
  const settings = { liveCoach: true, companyIntelSources: sourcesSetting, managedKeys: [], ...over } as unknown as PublicSettings
  const tree = CompanyIntelSection({ sources: null, settings, patch }) as unknown as El
  return { tree, patch, toggles: elementsOf(tree).filter((e) => e.type === ToggleRow), text: textOf(tree) }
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
})
