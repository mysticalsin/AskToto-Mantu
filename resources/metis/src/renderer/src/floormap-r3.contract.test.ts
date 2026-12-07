/**
 * Floor-map round 3 (gaps 3, 4, 13, 14): the overlay window must follow what the page opens, and the Ask button
 * must leave the caret in the input. Source contracts, because App.tsx and Bar.tsx are too large to mount.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../test-helpers/module-source'

function readAppSurface(): string {
  const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
  return parts
    .map((name) => readModuleSource(__dirname, `./features/bar/${name}`).text)
    .concat(readModuleSource(__dirname, './App').text)
    .join('\n')
    .replace(/\r\n/g, '\n')
}

const APP = readAppSurface()
const BAR = readFileSync(join(__dirname, 'components/Bar.tsx'), 'utf8').replace(/\r\n/g, '\n')
const STYLES = readFileSync(join(__dirname, 'styles/effects.css'), 'utf8')
const DEMO = readFileSync(join(__dirname, 'components/OnboardingDemoScene.tsx'), 'utf8')

describe('gap 4: opening History (a full surface) while the window is parked', () => {
  it('asks main to reveal when the page leaves hover-idle and the surface was not revealed', () => {
    const i = APP.indexOf('if (!overlayIdle) {')
    expect(i, 'the non-idle branch of the spring effect').toBeGreaterThan(-1)
    const branch = APP.slice(i, APP.indexOf('return', i))
    expect(branch).toMatch(/wasIdle: springIdleRef\.current/)
    expect(branch).toMatch(/surfaceRevealed: overlaySurfaceRevealed/)
    expect(branch).toMatch(/shouldRevealParkedOnLeftIdle\(parked\)/)
    expect(branch).toMatch(/window\.toto\.revealWidth\(\)/)
  })
})

describe('gap 3: Expand after Collapse', () => {
  it('Expand reveals a parked Hide/Island window instead of resizing a hairline', () => {
    const i = APP.indexOf('const onTogglePanel = useCallback')
    const block = APP.slice(i, APP.indexOf('[collapsed, view, confirmReviewNavigation', i))
    expect(block).toMatch(/setCollapsed\(false\)/)
    expect(block).toMatch(/if \(autoHideSetting\) revealOverlay\(\)/)
  })
})

describe('gap 13: Ask focuses the input', () => {
  it('the Ask submit button focuses the composer before it submits', () => {
    const i = BAR.indexOf('aria-label="Ask"')
    expect(i).toBeGreaterThan(-1)
    const tag = BAR.slice(i, BAR.indexOf('className', i))
    expect(tag).toMatch(/inputRef\.current\?\.focus\(\)/)
    expect(tag).toMatch(/props\.onSubmit\(\)/)
  })
})

describe('gap 14: the scripted demo input is visibly part of the demo', () => {
  it('marks the preview and gives its input a no-caret, default-cursor, dimmed look', () => {
    expect(DEMO).toMatch(/className="demo-preview w-full max-w-\[880px\]"/)
    const rule = /\.demo-preview input\b[^{]*\{([^}]*)\}/.exec(STYLES)
    expect(rule, 'a .demo-preview input rule in effects.css').not.toBeNull()
    expect(rule?.[1]).toMatch(/caret-color:\s*transparent/)
    expect(rule?.[1]).toMatch(/cursor:\s*default/)
  })
  it('keeps the demo content and keeps the preview inert', () => {
    expect(DEMO).toMatch(/\{\.\.\.\(\{ inert: '' \} as Record<string, string>\)\}/)
  })
})
