import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { CoachSourceStatus } from '@shared/live-coach/sources'
import { deferred, mountComponent, textOf, type El } from '../../test-helpers/hook-runtime'
import { Toggle, ToggleRow } from '../../ui/Toggle'
import { CoachSourcesSection } from './CoachSourcesSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const slot = (over: Partial<CoachSourceStatus> = {}): CoachSourceStatus => ({
  id: 'spotlight-ref',
  label: 'Spotlight Ref',
  role: 'read',
  slot: true,
  connected: false,
  allowed: false,
  note: 'not-connected',
  ...over
})
const deals = (over: Partial<CoachSourceStatus> = {}): CoachSourceStatus => ({
  id: `cmcp-${'a'.repeat(24)}`,
  label: 'Deals',
  role: 'read',
  slot: false,
  connected: true,
  allowed: false,
  note: 'ready',
  ...over
})
const clickup: CoachSourceStatus = {
  id: 'clickup',
  label: 'ClickUp',
  role: 'action',
  slot: false,
  connected: true,
  allowed: false,
  note: 'ready',
  pushTool: 'clickup_create_task'
}

function setup(
  sources: CoachSourceStatus[] | null,
  sourcesSetting: Record<string, boolean> = {},
  managedKeys: string[] = []
) {
  const patch = vi.fn()
  const settings = { liveCoach: true, liveCoachSources: sourcesSetting, managedKeys } as unknown as PublicSettings
  const mounted = mountComponent(CoachSourcesSection as never, { sources, settings, patch } as never)
  return { mounted, toggles: mounted.byType(ToggleRow), patch, text: mounted.text(), tree: mounted.tree() as El }
}

/** The name a switch exposes: the button's aria-label, after the row has handed its props to the control. */
function switchName(row: El): string {
  const toggle = mountComponent(ToggleRow as never, row.props).one((e) => e.type === Toggle, 'toggle')
  const sw = mountComponent(Toggle as never, toggle.props).one((e) => e.props.role === 'switch', 'switch')
  return String(sw.props['aria-label'])
}

const mail = (over: Partial<CoachSourceStatus> = {}): CoachSourceStatus => ({
  id: `cmcp-${'b'.repeat(24)}`,
  label: 'Mail',
  role: 'read',
  slot: false,
  connected: true,
  allowed: false,
  note: 'ready',
  ...over,
})

describe('Coach tab connections', () => {
  const copy = LIVE_COACH_COPY.sources
  it('shows the Spotlight Ref slot as "Not connected yet" with a switch that cannot be turned on', () => {
    const { text, toggles } = setup([slot()])
    expect(text).toContain('Spotlight Ref')
    expect(text).toContain('Not connected yet')
    expect(toggles).toHaveLength(1)
    expect(toggles[0].props.label).toBe('Let the coach use this')
    expect(toggles[0].props.on).toBe(false)
    expect(toggles[0].props.disabled).toBe(true)
  })
  it('every switch is off by default and the label is "Let the coach use this"', () => {
    const { toggles } = setup([slot({ connected: true, note: 'ready' }), deals(), clickup])
    expect(toggles).toHaveLength(3)
    for (const t of toggles) {
      expect(t.props.label).toBe(copy.switchLabel)
      expect(t.props.on).toBe(false)
      expect(t.props.disabled).toBe(false)
    }
  })
  it('turning one on writes only that connection under liveCoachSources', () => {
    const { toggles, patch } = setup([deals()], { other: true })
    toggles[1].props.onChange(true)
    expect(patch).toHaveBeenCalledWith({ liveCoachSources: { other: true, [`cmcp-${'a'.repeat(24)}`]: true } })
  })
  it('reads the switch from the setting, not from a stale list', () => {
    const { toggles } = setup([deals({ allowed: false })], { [`cmcp-${'a'.repeat(24)}`]: true })
    expect(toggles[1].props.on).toBe(true)
  })
  it('explains a connection with no read-only search, and a push connection', () => {
    expect(setup([deals({ note: 'no-read-tool' })]).text).toContain(copy.noReadTool)
    expect(setup([clickup]).text).toContain(copy.actionOnly)
  })
  it('says what a search sends, and that nothing is written until you confirm', () => {
    const desc = String(setup([deals()]).tree.props.desc)
    expect(desc).toContain('Each connection stays off until you switch it on')
    expect(desc).toContain('the company name and up to three short topics, never the transcript')
    expect(desc).toContain('Nothing is written until you confirm')
    expect(desc).not.toContain('Nothing is written or sent')
  })
  it('says a connection is not read while the coach is off', () => {
    const patch = vi.fn()
    const settings = { liveCoach: false, liveCoachSources: {}, managedKeys: [] } as unknown as PublicSettings
    const mounted = mountComponent(CoachSourcesSection as never, { sources: [deals()], settings, patch } as never)
    expect(String((mounted.tree() as El).props.desc)).toBe(copy.coachOff)
    const quiet = mountComponent(CoachSourcesSection as never, {
      sources: [deals()],
      settings,
      patch,
      noAudio: true
    } as never)
    expect(String((quiet.tree() as El).props.desc)).toBe(copy.coachOffNoAudio)
    expect(mounted.text()).not.toContain('Spotlight Ref')
    expect(mounted.byType(ToggleRow)).toHaveLength(0)
    expect(setup([deals()]).text).not.toContain(copy.coachOff)
  })
  it('shows a loading line, then an empty line', () => {
    expect(setup(null).text).toContain(copy.loading)
    const empty = setup([])
    expect(empty.text).toContain(copy.none)
  })
  it('always lists the Spotlight Ref slot, even while loading or when the list is empty', () => {
    for (const list of [null, []]) {
      const { text, toggles } = setup(list)
      expect(text).toContain('Spotlight Ref')
      expect(text).toContain(copy.notConnected)
      expect(toggles).toHaveLength(1)
      expect(toggles[0].props.label).toBe(copy.switchLabel)
      expect(toggles[0].props.on).toBe(false)
    }
  })
  it('points the empty state at where to connect', () => {
    expect(copy.none).toMatch(/Settings/)
    // Connections are added under the Brain tab. There is no place called "Connections" in Settings.
    expect(copy.none).toMatch(/Brain/)
    expect(copy.none).not.toMatch(/Settings, Connections/)
    expect(setup([]).text).toContain(copy.none)
  })
  it('keeps a switch for every connection that exists beside the slot', () => {
    const { toggles, text } = setup([deals({ label: 'Mail' }), clickup])
    expect(toggles).toHaveLength(3)
    expect(text).toContain('Spotlight Ref')
    expect(text).toContain('Mail')
    expect(text).not.toContain(copy.none)
  })
  it('gives every switch its own name, and that name includes the source', () => {
    const sources = [slot({ connected: true, note: 'ready' }), deals(), clickup]
    const names = setup(sources).toggles.map(switchName)
    expect(new Set(names).size).toBe(3)
    const label = 'Let the coach use this'
    expect(names).toEqual(['Spotlight Ref: ' + label, 'Deals: ' + label, 'ClickUp: ' + label])
  })
  it('stale settings echo keeps an unconfirmed source when a third toggle is clicked', () => {
    const dealsId = deals().id
    const mailId = mail().id
    const patch = vi.fn()
    const base = { liveCoach: true, liveCoachSources: {}, managedKeys: [] } as unknown as PublicSettings
    const list = [slot({ connected: true, note: 'ready' }), deals(), mail(), clickup]
    const mounted = mountComponent(CoachSourcesSection as never, { sources: list, settings: base, patch } as never)
    const click = (label: string): void => {
      const rows = mounted.byType(ToggleRow)
      const i = list.findIndex((s) => s.label === label)
      ;(rows[i]!.props as { onChange(on: boolean): void }).onChange(true)
    }
    click('Deals')
    click('Mail')
    mounted.update({ settings: { ...base, liveCoachSources: { [dealsId]: true } } as PublicSettings })
    click('ClickUp')
    expect(patch).toHaveBeenLastCalledWith({
      liveCoachSources: { [dealsId]: true, [mailId]: true, clickup: true },
    })
  })
  it('rejected save clears pending so the switch matches saved settings', async () => {
    const dealsId = deals().id
    const patch = vi.fn(() => Promise.reject(new Error('write failed')))
    const settings = {
      liveCoach: true,
      liveCoachSources: { [dealsId]: true },
      managedKeys: [],
    } as unknown as PublicSettings
    const list = [slot({ connected: true, note: 'ready' }), deals()]
    const mounted = mountComponent(CoachSourcesSection as never, { sources: list, settings, patch } as never)
    const row = mounted.byType(ToggleRow)[1]!
    ;(row.props as { onChange(on: boolean): void }).onChange(false)
    await mounted.settle()
    expect((mounted.byType(ToggleRow)[1]!.props as { on: boolean }).on).toBe(true)
  })
  it('rapid toggles with deferred saves keep the last intent through stale echoes', async () => {
    const dealsId = deals().id
    const saves: ReturnType<typeof deferred<void>>[] = []
    const patch = vi.fn(() => {
      const d = deferred<void>()
      saves.push(d)
      return d.promise
    })
    const base = { liveCoach: true, liveCoachSources: {}, managedKeys: [] } as unknown as PublicSettings
    const list = [slot({ connected: true, note: 'ready' }), deals(), mail()]
    const mounted = mountComponent(CoachSourcesSection as never, { sources: list, settings: base, patch } as never)
    const flipDeals = (on: boolean): void => {
      ;(mounted.byType(ToggleRow)[1]!.props as { onChange(on: boolean): void }).onChange(on)
    }
    flipDeals(true)
    flipDeals(false)
    flipDeals(true)
    mounted.update({
      settings: { ...base, liveCoachSources: { [dealsId]: true } } as PublicSettings,
    })
    saves[0]!.resolve()
    await mounted.settle()
    mounted.update({ settings: { ...base, liveCoachSources: {} } as PublicSettings })
    saves[1]!.resolve()
    await mounted.settle()
    const mailRow = mounted.byType(ToggleRow)[2]!
    ;(mailRow.props as { onChange(on: boolean): void }).onChange(true)
    const dealsRow = mounted.byType(ToggleRow)[1]!
    expect((dealsRow.props as { on: boolean }).on).toBe(true)
    const mailId = mail().id
    expect(patch).toHaveBeenLastCalledWith({ liveCoachSources: { [dealsId]: true, [mailId]: true } })
  })
  it('locks every connection switch when IT manages live coach sources', () => {
    const sources = [slot({ connected: true, note: 'ready' }), deals(), clickup]
    const { toggles, patch } = setup(sources, {}, ['liveCoachSources'])
    expect(toggles).toHaveLength(3)
    for (const row of toggles) {
      expect(row.props.disabled).toBe(true)
      expect(row.props.managedChip).toBe(true)
      const toggle = mountComponent(ToggleRow as never, row.props).one((e) => e.type === Toggle, 'toggle')
      const sw = mountComponent(Toggle as never, toggle.props).one((e) => e.props.role === 'switch', 'switch')
      expect(sw.props.disabled).toBe(true)
      sw.props.onClick({ stopPropagation(): void {} })
    }
    expect(patch).not.toHaveBeenCalled()
  })
})
