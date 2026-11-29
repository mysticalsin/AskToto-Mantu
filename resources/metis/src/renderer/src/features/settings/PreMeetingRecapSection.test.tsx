import { describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { DEFAULT_SETTINGS } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { elementsOf, textOf, type El } from '../../test-helpers/hook-runtime'
import { ToggleRow } from '../../ui/Toggle'
import { externalRecapHint, internalRecapHint, PreMeetingRecapSection } from './PreMeetingRecapSection'

function setup(over: Partial<PublicSettings> = {}) {
  const patch = vi.fn()
  const settings = {
    ...DEFAULT_SETTINGS,
    managedKeys: [],
    ...over
  } as PublicSettings
  const tree = PreMeetingRecapSection({ settings, patch }) as unknown as El
  const toggles = elementsOf(tree).filter((e) => e.type === ToggleRow)
  return { patch, toggles, text: elementsOf(tree).map((e) => textOf(e)).join(' ') }
}

describe('PreMeetingRecapSection', () => {
  it('MEETINGS-AC-21: external is on and internal is off, and the hint says an empty domain counts as external', () => {
    const { toggles, text } = setup()
    expect(toggles.map((t) => t.props.label)).toEqual(['External meetings', 'Internal meetings'])
    expect(toggles[0]!.props.on).toBe(true)
    expect(toggles[1]!.props.on).toBe(false)
    expect(text).toContain(LIVE_COACH_COPY.recapSettings.externalHint)
    expect(LIVE_COACH_COPY.recapSettings.externalHint).toMatch(/empty/i)
    expect(LIVE_COACH_COPY.recapSettings.externalHint).toContain('until you save a domain there')
    expect(LIVE_COACH_COPY.recapSettings.externalHint).not.toContain('every meeting')
    expect(LIVE_COACH_COPY.recapSettings.externalHint).toMatch(/Settings → Meetings/)
    expect(text).not.toMatch(/tenant|client id|@/i)
    expect(internalRecapHint('')).toContain('no allowed email domain yet')
    expect(internalRecapHint('')).not.toContain('that same domain')
    expect(internalRecapHint('example.com')).toBe(LIVE_COACH_COPY.recapSettings.internalHint)
  })

  it('waits for Microsoft sign-in before saying the reminder can read the calendar', () => {
    const waiting = externalRecapHint(false)
    expect(waiting).toMatch(/Microsoft sign-in/)
    expect(waiting).toMatch(/Settings → Meetings/)
    expect(waiting).toMatch(/empty/i)
    expect(waiting).toContain('until you save a domain there')
    expect(waiting).not.toContain('every meeting')
    expect(externalRecapHint(true)).toBe(LIVE_COACH_COPY.recapSettings.externalHint)
    expect(externalRecapHint(null)).toBe(LIVE_COACH_COPY.recapSettings.externalHint)
    const { text } = setup()
    const shown = PreMeetingRecapSection({
      settings: { ...DEFAULT_SETTINGS, managedKeys: [] } as PublicSettings,
      patch: () => undefined,
      calendarReady: false
    }) as unknown as El
    expect(textOf(shown)).toContain('Microsoft sign-in')
    expect(text).not.toContain('Microsoft sign-in')
  })

  it('writes only the switch that changed', () => {
    const { toggles, patch } = setup()
    toggles[0]!.props.onChange(false)
    toggles[1]!.props.onChange(true)
    expect(patch).toHaveBeenNthCalledWith(1, { preMeetingRecapExternal: false })
    expect(patch).toHaveBeenNthCalledWith(2, { preMeetingRecapInternal: true })
    expect(patch.mock.calls.some((c) => 'liveCoach' in (c[0] as object))).toBe(false)
  })
})
