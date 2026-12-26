import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import {
  OVERLAY_RECOVERY_PASS_MS,
  applyOverlayChrome,
  initialOverlayChrome,
  nearestDisplay,
  planOverlayPass,
  readOverlayChrome,
  reanchorFreeBounds,
  transitionOverlayChrome,
  type DisplayInfo,
  type OverlayApplied,
  type OverlayChrome,
  type OverlayChromeEvent,
  type OverlayDesired,
  type OverlayObserved
} from './overlay-state'

const left: DisplayInfo = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1512, height: 982 },
  workArea: { x: 0, y: 39, width: 1512, height: 943 }
}
const right: DisplayInfo = {
  id: 2,
  bounds: { x: 1512, y: 0, width: 1920, height: 1080 },
  workArea: { x: 1512, y: 25, width: 1920, height: 1055 }
}

const bar = { x: 316, y: 47, width: 880, height: 120 }
const topEdge = (width: number, _height: number, display: DisplayInfo): { x: number; y: number } => ({
  x: Math.round(display.workArea.x + (display.workArea.width - width) / 2),
  y: display.workArea.y + 8
})

function desired(patch: Partial<OverlayDesired> = {}): OverlayDesired {
  return {
    anchor: bar,
    anchorDisplayId: 1,
    visible: true,
    alwaysOnTop: true,
    contentProtection: true,
    clickThrough: false,
    layout: 'bar',
    parked: false,
    ...patch
  }
}
const observed = (patch: Partial<OverlayObserved> = {}): OverlayObserved => ({
  bounds: bar,
  visible: true,
  alwaysOnTop: true,
  ...patch
})
const unknownApplied: OverlayApplied = { contentProtection: null, clickThrough: null }

function plan(
  over: {
    desired?: Partial<OverlayDesired>
    observed?: Partial<OverlayObserved>
    applied?: OverlayApplied
    displays?: DisplayInfo[]
    mode?: 'free' | 'delegate'
    forceReanchor?: boolean
    reassert?: boolean
  } = {}
): ReturnType<typeof planOverlayPass> {
  return planOverlayPass({
    desired: desired(over.desired),
    observed: observed(over.observed),
    applied: over.applied ?? { contentProtection: true, clickThrough: false },
    displays: over.displays ?? [left, right],
    mode: over.mode ?? 'free',
    forceReanchor: over.forceReanchor ?? false,
    reassert: over.reassert ?? false,
    barMinHeight: 44,
    topEdgePosition: topEdge
  })
}

describe('OVERLAY_RECOVERY_PASS_MS', () => {
  it('is the bounded schedule 0, 250, 1000, 2500', () => {
    expect([...OVERLAY_RECOVERY_PASS_MS]).toEqual([0, 250, 1000, 2500])
  })
})

describe('nearestDisplay', () => {
  it('prefers the display with the largest overlap, else the nearest by centre', () => {
    expect(nearestDisplay({ x: 1600, y: 100, width: 880, height: 120 }, [left, right])?.id).toBe(2)
    expect(nearestDisplay({ x: 4000, y: 100, width: 880, height: 120 }, [left, right])?.id).toBe(2)
    expect(nearestDisplay({ x: -3000, y: 100, width: 880, height: 120 }, [left, right])?.id).toBe(1)
    expect(nearestDisplay(bar, [])).toBeNull()
  })
})

describe('reanchorFreeBounds', () => {
  it('leaves a window that is still on the work area alone', () => {
    expect(reanchorFreeBounds(bar, left.workArea, 44)).toEqual(bar)
  })
  it('clamps a window grown past the work area height and slides it up to fit', () => {
    const tall = { x: 316, y: 600, width: 880, height: 900 }
    const next = reanchorFreeBounds(tall, left.workArea, 44)
    expect(next.height).toBeLessThanOrEqual(left.workArea.height - 48)
    expect(next.y + next.height).toBeLessThanOrEqual(left.workArea.y + left.workArea.height)
  })
  it('pulls a window that is entirely off the work area back inside it', () => {
    const next = reanchorFreeBounds({ x: 4000, y: 4000, width: 880, height: 120 }, left.workArea, 44)
    expect(next.x + next.width).toBeLessThanOrEqual(left.workArea.x + left.workArea.width)
    expect(next.y).toBeLessThanOrEqual(left.workArea.y + left.workArea.height - 120)
  })
})

describe('planOverlayPass', () => {
  it('plans nothing when applied already equals desired', () => {
    expect(plan()).toEqual([])
  })

  it('restores the desired position when the OS moved the window, keeping the live size', () => {
    const moved = { x: 100, y: 500, width: 880, height: 164 }
    const actions = plan({ observed: { bounds: moved } })
    expect(actions).toEqual([{ kind: 'setBounds', bounds: { x: 316, y: 47, width: 880, height: 164 } }])
  })

  it('re-anchors to the top edge of the nearest work area when its display disappeared', () => {
    const actions = plan({
      desired: { anchor: { x: 2000, y: 60, width: 880, height: 120 }, anchorDisplayId: 2 },
      observed: { bounds: { x: 2000, y: 60, width: 880, height: 120 } },
      displays: [left]
    })
    expect(actions).toEqual([{ kind: 'setBounds', bounds: { x: 316, y: 47, width: 880, height: 120 } }])
  })

  it('shows a window that should be visible and is not, but never hides one', () => {
    expect(plan({ observed: { visible: false } })).toEqual([{ kind: 'show' }])
    expect(plan({ desired: { visible: false }, observed: { visible: true } })).toEqual([])
    expect(plan({ desired: { visible: false }, observed: { visible: false } })).toEqual([])
  })

  it('restores always-on-top when it was lost', () => {
    expect(plan({ observed: { alwaysOnTop: false } })).toEqual([{ kind: 'alwaysOnTop' }])
  })

  it('reasserts unobservable properties from the live desired values when asked or when never applied', () => {
    expect(plan({ applied: unknownApplied })).toEqual([
      { kind: 'contentProtection', on: true },
      { kind: 'clickThrough', on: false }
    ])
    expect(plan({ reassert: true })).toEqual([
      { kind: 'alwaysOnTop' },
      { kind: 'contentProtection', on: true },
      { kind: 'clickThrough', on: false }
    ])
  })

  it('applies a desired change in content protection (and only that)', () => {
    expect(plan({ desired: { contentProtection: false } })).toEqual([{ kind: 'contentProtection', on: false }])
  })

  it('delegate mode asks the app to re-anchor only when forced or the window drifted', () => {
    expect(plan({ mode: 'delegate' })).toEqual([])
    expect(plan({ mode: 'delegate', forceReanchor: true })).toEqual([{ kind: 'reanchor' }])
    expect(plan({ mode: 'delegate', observed: { bounds: { x: 0, y: 300, width: 8, height: 2 } } })).toEqual([
      { kind: 'reanchor' }
    ])
    expect(plan({ mode: 'delegate', desired: { anchorDisplayId: 7 } })).toEqual([{ kind: 'reanchor' }])
  })

  it('plans no bounds action without displays', () => {
    expect(plan({ displays: [], observed: { bounds: { x: 1, y: 1, width: 880, height: 120 } } })).toEqual([])
  })
})

describe('a chosen display (Show Métis on)', () => {
  const left = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1800, height: 1169 },
    workArea: { x: 0, y: 38, width: 1800, height: 1131 }
  }
  const fold = {
    id: 3,
    bounds: { x: 1850, y: 0, width: 1920, height: 1080 },
    workArea: { x: 1850, y: 25, width: 1920, height: 1055 }
  }
  const top = {
    id: 2,
    bounds: { x: -70, y: -1080, width: 1920, height: 1080 },
    workArea: { x: -70, y: -1055, width: 1920, height: 1055 }
  }
  const base = (target: typeof fold | null, at: typeof left) => ({
    desired: {
      anchor: null,
      anchorDisplayId: at.id,
      visible: true,
      alwaysOnTop: true,
      contentProtection: true,
      clickThrough: false,
      layout: 'bar' as const,
      parked: false
    },
    observed: {
      bounds: { x: at.workArea.x + 460, y: at.workArea.y + 8, width: 880, height: 120 },
      visible: true,
      alwaysOnTop: true
    },
    applied: { contentProtection: true, clickThrough: false },
    displays: [left, top, fold],
    mode: 'free' as const,
    forceReanchor: false,
    reassert: false,
    barMinHeight: 56,
    target,
    topEdgePosition: (w: number, _h: number, d: typeof fold) => ({
      x: Math.round(d.workArea.x + (d.workArea.width - w) / 2),
      y: d.workArea.y + 8
    })
  })
  it('moves a bar on another display to the top centre of the chosen one, even with negative coordinates', () => {
    expect(planOverlayPass(base(fold, left))).toContainEqual({
      kind: 'setBounds',
      bounds: { x: 1850 + 520, y: 33, width: 880, height: 120 }
    })
    expect(planOverlayPass(base(top, left))).toContainEqual({
      kind: 'setBounds',
      bounds: { x: -70 + 520, y: -1055 + 8, width: 880, height: 120 }
    })
  })
  it('leaves a bar that is already on the chosen display, and every bar in pointer mode', () => {
    expect(planOverlayPass(base(left, left)).some((a) => a.kind === 'setBounds')).toBe(false)
    expect(planOverlayPass(base(null, left)).some((a) => a.kind === 'setBounds')).toBe(false)
  })
  it('asks a parked window to re-anchor when it is off the chosen display', () => {
    const input = base(fold, left)
    expect(planOverlayPass({ ...input, mode: 'delegate' })).toContainEqual({ kind: 'reanchor' })
    expect(planOverlayPass({ ...base(left, left), mode: 'delegate' }).some((a) => a.kind === 'reanchor')).toBe(false)
  })

  it('ignores desired.parked', () => {
    expect(plan({ desired: { parked: true } })).toEqual(plan({ desired: { parked: false } }))
  })
})

const busy: OverlayChrome = {
  minimized: true,
  islandResting: true,
  pinned: true,
  settingsSurfaceOpen: true,
  parkLatched: true
}

function step(event: OverlayChromeEvent, from: OverlayChrome = busy): OverlayChrome {
  return transitionOverlayChrome(from, event)
}

describe('transitionOverlayChrome', () => {
  it('restore-session writes the three saved flags and leaves the pin and latch', () => {
    const restored = step({
      type: 'restore-session',
      minimized: false,
      islandResting: false,
      settingsSurfaceOpen: false
    })
    expect(restored).toEqual({
      ...busy,
      minimized: false,
      islandResting: false,
      settingsSurfaceOpen: false
    })
  })

  it('exclusive-onboarding clears minimised, rest and Settings', () => {
    expect(step({ type: 'exclusive-onboarding' })).toEqual({
      ...busy,
      minimized: false,
      islandResting: false,
      settingsSurfaceOpen: false
    })
  })

  it('clear-minimized clears only the pill', () => {
    expect(step({ type: 'clear-minimized' })).toEqual({ ...busy, minimized: false })
  })

  it('renderer-gone clears only the pill', () => {
    expect(step({ type: 'renderer-gone' })).toEqual({ ...busy, minimized: false })
  })

  it('set-resting writes island rest and nothing else', () => {
    expect(step({ type: 'set-resting', islandResting: false })).toEqual({ ...busy, islandResting: false })
  })

  it('minimize drops rest and raises the pill', () => {
    expect(step({ type: 'minimize' })).toEqual({ ...busy, islandResting: false, minimized: true })
  })

  it('expand-pill clears only the pill', () => {
    expect(step({ type: 'expand-pill' })).toEqual({ ...busy, minimized: false })
  })

  it('drop-pin clears only Keep open', () => {
    expect(step({ type: 'drop-pin' })).toEqual({ ...busy, pinned: false })
  })

  it('set-pin stores the session pin and nothing else', () => {
    expect(step({ type: 'set-pin', pinned: false })).toEqual({ ...busy, pinned: false })
    expect(step({ type: 'set-pin', pinned: true }, { ...busy, pinned: false }).pinned).toBe(true)
  })

  it('begin-park sets island rest and does not latch', () => {
    expect(step({ type: 'begin-park' }, { ...busy, islandResting: false })).toEqual({ ...busy, islandResting: true })
  })

  it('latch-park writes only the park latch', () => {
    expect(step({ type: 'latch-park', latched: false })).toEqual({ ...busy, parkLatched: false })
    expect(step({ type: 'latch-park', latched: true }, { ...busy, parkLatched: false }).parkLatched).toBe(true)
  })

  it('clear-latch drops only the park latch', () => {
    expect(step({ type: 'clear-latch' })).toEqual({ ...busy, parkLatched: false })
  })

  it('layout-park clears the latch and rests', () => {
    expect(step({ type: 'layout-park' }, { ...busy, islandResting: false })).toEqual({
      ...busy,
      parkLatched: false,
      islandResting: true
    })
  })

  it('reveal clears the latch and rest and leaves the pill', () => {
    expect(step({ type: 'reveal' })).toEqual({ ...busy, parkLatched: false, islandResting: false })
  })

  it('open-settings opens Settings and clears rest and the pill', () => {
    expect(step({ type: 'open-settings' })).toEqual({
      ...busy,
      settingsSurfaceOpen: true,
      islandResting: false,
      minimized: false
    })
  })

  it('leave-settings closes Settings and rests only when the layout hovers', () => {
    expect(step({ type: 'leave-settings', hover: true }, { ...busy, islandResting: false })).toEqual({
      ...busy,
      settingsSurfaceOpen: false,
      islandResting: true
    })
    expect(step({ type: 'leave-settings', hover: false })).toEqual({ ...busy, settingsSurfaceOpen: false })
  })

  it('surface-open clears rest so History stays open', () => {
    expect(step({ type: 'surface-open' })).toEqual({ ...busy, islandResting: false })
  })

  it('placement-moved clears only the park latch', () => {
    expect(step({ type: 'placement-moved' })).toEqual({ ...busy, parkLatched: false })
  })

  it('does not mutate the input record', () => {
    const before = { ...busy }
    step({ type: 'minimize' })
    expect(busy).toEqual(before)
  })

  it('a missing record starts clear, and an unknown event changes nothing', () => {
    expect(transitionOverlayChrome(null as never, { type: 'clear-minimized' })).toEqual(initialOverlayChrome())
    expect(transitionOverlayChrome(busy, { type: 'nope' } as never)).toEqual(busy)
    expect(transitionOverlayChrome(busy, undefined as never)).toEqual(busy)
  })

  it('coerces non-boolean event fields to false', () => {
    const restored = transitionOverlayChrome(busy, {
      type: 'restore-session',
      minimized: 1 as never,
      islandResting: 'yes' as never,
      settingsSurfaceOpen: 0 as never
    })
    expect(restored).toEqual({ ...busy, minimized: false, islandResting: false, settingsSurfaceOpen: false })
    expect(step({ type: 'set-pin', pinned: 1 as never }).pinned).toBe(false)
    expect(step({ type: 'set-resting', islandResting: 'no' as never }).islandResting).toBe(false)
    expect(step({ type: 'latch-park', latched: 1 as never }).parkLatched).toBe(false)
  })
})

const chromeFlags = ['isMinimized', 'islandResting', 'overlayPinned', 'settingsSurfaceOpen', 'overlayParkLatched']

function clearChrome(): void {
  applyOverlayChrome({ type: 'exclusive-onboarding' })
  applyOverlayChrome({ type: 'drop-pin' })
  applyOverlayChrome({ type: 'clear-latch' })
}

describe('applyOverlayChrome store', () => {
  it('is the only session record, and a read is a copy', () => {
    clearChrome()
    const before = readOverlayChrome()
    expect(before).toEqual(initialOverlayChrome())
    const after = applyOverlayChrome({ type: 'minimize' })
    expect(after).toEqual({ ...initialOverlayChrome(), minimized: true })
    expect(before.minimized).toBe(false)
    expect(readOverlayChrome()).toEqual(after)
    applyOverlayChrome({ type: 'set-pin', pinned: true })
    expect(readOverlayChrome()).toEqual({ ...initialOverlayChrome(), minimized: true, pinned: true })
    clearChrome()
    expect(readOverlayChrome()).toEqual(initialOverlayChrome())
  })

  it('an unknown or empty event leaves the store as it is', () => {
    clearChrome()
    applyOverlayChrome({ type: 'set-pin', pinned: true })
    const pinned = readOverlayChrome()
    expect(applyOverlayChrome({ type: 'nope' } as never)).toEqual(pinned)
    expect(applyOverlayChrome(undefined as never)).toEqual(pinned)
    expect(readOverlayChrome()).toEqual(pinned)
    clearChrome()
  })

  it('does not change a plan', () => {
    clearChrome()
    applyOverlayChrome({ type: 'begin-park' })
    applyOverlayChrome({ type: 'latch-park', latched: true })
    expect(plan()).toEqual([])
    expect(plan({ desired: { parked: true } })).toEqual(plan({ desired: { parked: false } }))
    clearChrome()
  })
})

describe('overlay chrome source contract', () => {
  it('index.ts has no direct write of a chrome flag', () => {
    const raw = readModuleSource(__dirname, '../../index').text
    const source = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
      .replace(/`(?:\\.|[^`\\])*`/g, '``')
      .replace(/'(?:\\.|[^'\\])*'/g, "''")
      .replace(/"(?:\\.|[^"\\])*"/g, '""')
    for (const flag of chromeFlags) {
      const write = `(?:^|[^\\w.$])${flag}\\s*(?:\\+\\+|--|(?:[-+*/%&|^]|<<|>>>|>>)?=)(?!=)`
      expect(source, flag).not.toMatch(new RegExp(write))
      expect(source, flag).not.toMatch(new RegExp(`(?:^|[^\\w.$])${flag}\\s*\\}`))
      expect(source, flag).not.toMatch(new RegExp(`\\b(?:let|var|const)\\s+${flag}\\b`))
    }
    expect(source).not.toContain('typeof applyOverlayChrome')
    expect(source).not.toContain('bindOverlayChrome')
    expect(source).not.toContain('overlayChromeFromFlags')
    expect(source).not.toContain('overlayChromeTuple')
  })

  it('index.ts reads through getters and writes only through applyOverlayChrome', () => {
    const source = readModuleSource(__dirname, '../../index').text
    const events = [
      'restore-session',
      'exclusive-onboarding',
      'clear-minimized',
      'renderer-gone',
      'set-resting',
      'minimize',
      'expand-pill',
      'drop-pin',
      'set-pin',
      'begin-park',
      'latch-park',
      'clear-latch',
      'layout-park',
      'reveal',
      'open-settings',
      'leave-settings',
      'surface-open',
      'placement-moved'
    ]
    for (const type of events) expect(source, type).toMatch(new RegExp(`type:\\s*'${type}'`))
    expect(source).toMatch(/function isMinimized\(\): boolean \{\s*return readOverlayChrome\(\)\.minimized\s*\}/)
    expect(source).toMatch(/function islandResting\(\): boolean \{\s*return readOverlayChrome\(\)\.islandResting\s*\}/)
    expect(source).toMatch(/function overlayPinned\(\): boolean \{\s*return readOverlayChrome\(\)\.pinned\s*\}/)
    expect(source).toMatch(
      /function settingsSurfaceOpen\(\): boolean \{\s*return readOverlayChrome\(\)\.settingsSurfaceOpen\s*\}/
    )
    expect(source).toMatch(
      /function overlayParkLatched\(\): boolean \{\s*return readOverlayChrome\(\)\.parkLatched\s*\}/
    )
    expect(source).not.toContain('transitionOverlayChrome(')
  })

  it('the planner does not read session chrome', () => {
    const source = readModuleSource(__dirname, './overlay-state').text
    const planner = source.slice(
      source.indexOf('export function planOverlayPass'),
      source.indexOf('export interface OverlayChrome')
    )
    expect(planner).not.toMatch(/readOverlayChrome|currentOverlayChrome|bindOverlayChrome/)
    expect(planner).not.toMatch(/overlayChromeParked|input\.chrome/)
    expect(source).not.toMatch(/bindOverlayChrome|currentOverlayChrome|overlayChromeFromFlags|overlayChromeTuple/)
  })
})
