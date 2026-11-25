import { describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { CoachSourceStatus } from '@shared/live-coach/sources'
import { elementsOf, textOf, type El } from '../../test-helpers/hook-runtime'
import { ToggleRow } from '../../ui/Toggle'
import { CoachSourcesSection } from './CoachSourcesSection'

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

function setup(sources: CoachSourceStatus[] | null, sourcesSetting: Record<string, boolean> = {}) {
  const patch = vi.fn()
  const settings = { liveCoach: true, liveCoachSources: sourcesSetting, managedKeys: [] } as unknown as PublicSettings
  const tree = CoachSourcesSection({ sources, settings, patch }) as unknown as El
  const toggles = elementsOf(tree).filter((e) => e.type === ToggleRow)
  return { tree, toggles, patch, text: textOf(tree) }
}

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
  it('says that nothing is written without a confirm', () => {
    expect(String(setup([deals()]).tree.props.desc)).toContain('Nothing is written or sent without your confirm')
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
})
