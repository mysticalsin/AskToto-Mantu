import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readAppCss } from '../../../../scripts/lib/read-app-css.mjs'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'

function readAppSurface(): string {
  const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
  return parts
    .map((name) => readModuleSource(__dirname, `../features/bar/${name}`).text)
    .concat(readModuleSource(__dirname, '../App').text)
    .join('\n')
    .replace(/\r\n/g, '\n')
}

const peek = readFileSync(join(__dirname, './OverlayPeek.tsx'), 'utf8')
const css = readAppCss()
const app = readAppSurface()

describe('OverlayPeek hide rest is invisible', () => {
  it('hide is a transparent hairline; island keeps the visible peek', () => {
    expect(peek).toMatch(/overlay-hide-target/)
    // G52 split the rests: the hide branch never hugs width; the Island body does.
    const hideBranch = peek.slice(peek.indexOf("if (rest === 'hide')"), peek.indexOf('<IslandPeek'))
    expect(hideBranch).toContain('overlay-hide-target')
    expect(hideBranch).not.toContain('data-hug-width')
    expect(peek.slice(peek.indexOf('export function OverlayPeekBody'))).toContain('data-hug-width')
    expect(app).toMatch(/overlayHoverIdle/)
    expect(app).toMatch(/overlayHoverForced/)
    expect(app).toMatch(/reveal-now/)
    expect(app).toMatch(/overlayRestsHidden\(overlayLayout\)/)
    const hide = css.slice(css.indexOf('.overlay-hide-target {'), css.indexOf('.overlay-peek {'))
    expect(hide).toMatch(/width:\s*8px/)
    expect(hide).toMatch(/height:\s*2px/)
    expect(hide).toMatch(/background:\s*transparent/)
    expect(hide).toMatch(/pointer-events:\s*none/)
    expect(hide).not.toMatch(/rgba\(\s*8,\s*4,\s*16/)
    expect(hide).not.toMatch(/min-height:\s*28px/)
    expect(app).toMatch(/overlayPeeked/)
    expect(app).toMatch(/p-0/)
    expect(app).toMatch(
      /function parkOverlayAfterHide\(force = false\): void \{\s*if \(force\) setPinned\(false, false\)[^\n]*\n\s*void (?:Promise\.resolve\()?window\.toto\.parkAfterHide\(force\)\)?\.catch\(\(\) => \{\}\)/
    )
    expect(app).toContain('const parkCurrentOverlayAfterHide = useCallback')
    expect(app).toMatch(/overlayShowPeek/)
    expect(app).toMatch(/overlay-spring/)
    expect(app).toMatch(/collapse-now/)
    expect(app).not.toMatch(/overlay-reveal/)
    expect(css).toMatch(/\.overlay-spring--in/)
    expect(css).toMatch(/\.overlay-spring--out/)
    expect(css).toMatch(/transform-origin:\s*top center/)
    expect(css).not.toMatch(/\.overlay-reveal \{/)
  })
})
