import { describe, expect, it } from 'vitest'

/** Flags and writers the lifted index.ts handlers expect. The real transition runs in the harness. */
export function chromeFlagsForLift(minimized: boolean, resting: boolean, latched: boolean): string {
  return [
    `let minimizedFlag = ${minimized}; let restingFlag = ${resting}; let pinnedFlag = false;`,
    `let settingsFlag = false; let latchedFlag = ${latched};`,
    'function isMinimized() { return minimizedFlag; } function islandResting() { return restingFlag; }',
    'function overlayPinned() { return pinnedFlag; } function settingsSurfaceOpen() { return settingsFlag; }',
    'function overlayParkLatched() { return latchedFlag; }',
    'function applyOverlayChrome(event) {',
    '  const next = transitionOverlayChrome({',
    '    minimized: minimizedFlag, islandResting: restingFlag, pinned: pinnedFlag,',
    '    settingsSurfaceOpen: settingsFlag, parkLatched: latchedFlag',
    '  }, event);',
    '  minimizedFlag = next.minimized; restingFlag = next.islandResting; pinnedFlag = next.pinned;',
    '  settingsFlag = next.settingsSurfaceOpen; latchedFlag = next.parkLatched;',
    '}'
  ].join('\n')
}

describe('chromeFlagsForLift', () => {
  it('gives a lifted handler the five getters and the real transition', () => {
    const source = chromeFlagsForLift(true, false, true)
    expect(source).toContain('function isMinimized()')
    expect(source).toContain('function islandResting()')
    expect(source).toContain('function overlayPinned()')
    expect(source).toContain('function settingsSurfaceOpen()')
    expect(source).toContain('function overlayParkLatched()')
    expect(source).toContain('transitionOverlayChrome(')
    expect(source).toContain('let minimizedFlag = true')
    expect(source).toContain('let restingFlag = false')
    expect(source).toContain('let latchedFlag = true')
  })
})
