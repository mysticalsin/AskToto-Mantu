import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readAppCss } from '../../../scripts/lib/read-app-css.mjs'
import { describe, expect, it } from 'vitest'
import {
  CIRCLE_REST_HOST_PX,
  circleRestWindowPx,
  decideCircleRestMinimize,
  isCircleRestWrongSlab,
  minimizedCircleRestBounds
} from '@shared/overlay-orb'
import { overlayHugNextWidth, overlayHugWidthFloor } from '@shared/overlay-chrome'
import { readModuleSource } from '../../test-helpers/module-source'

function readAppSurface(): string {
  const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
  return parts
    .map((name) => readModuleSource(__dirname, `./features/bar/${name}`).text)
    .concat(readModuleSource(__dirname, './App').text)
    .join('\n')
    .replace(/\r\n/g, '\n')
}

const root = join(__dirname)
const app = readAppSurface()
const orb = readFileSync(join(root, 'components', 'ObsidianOrb.tsx'), 'utf8')
const pill = readFileSync(join(root, 'components', 'ControlPill.tsx'), 'utf8')
const index = readFileSync(join(__dirname, '../../main/index.ts'), 'utf8')

describe('circle-expand: click Expand Métis must not snap back', () => {
  it('auto-collapses only when styleChanged, not every expanded frame', () => {
    const expandedJarvis = {
      layout: 'bar' as const,
      style: 'obsidian' as const,
      minimized: false,
      styleChanged: false
    }
    // Totos-Mac: unminimize then overlayOrbRestIsCircle && !minimized re-collapsed.
    expect(decideCircleRestMinimize(expandedJarvis)).toBe('stay')
    expect(decideCircleRestMinimize({ ...expandedJarvis, style: 'jakub' })).toBe('stay')
    expect(decideCircleRestMinimize({ ...expandedJarvis, styleChanged: true })).toBe('minimize')
    expect(decideCircleRestMinimize({ ...expandedJarvis, minimized: true, styleChanged: true })).toBe('stay')
    expect(
      decideCircleRestMinimize({
        layout: 'bar',
        style: 'bar',
        minimized: true,
        styleChanged: true
      })
    ).toBe('expand')
    expect(app).toMatch(/styleChanged/)
    expect(app).toMatch(/decideCircleRestMinimize/)
    expect(app).toMatch(/if \(view === 'settings'\) return/)
    expect(app).not.toMatch(/if \(view === 'settings'\) setView\('answer'\)/)
    expect(app).not.toMatch(/if \(view !== 'settings' && !minimized\)/)
    expect(app).not.toMatch(/overlayOrbRestIsCircle\(overlayLayout, overlayOrbStyle\)[\s\S]*!minimized/)
  })

  it('Expand Métis click activates; the drag hook owns the one click-versus-drag decision', () => {
    // A click that never crossed the dead zone reaches onClick; the click that ends a drag is swallowed in the
    // hook's onClickCapture (window-drag-controller.test.ts). No second component-level flag.
    expect(orb).toMatch(/onClick=\{onActivate\}/)
    expect(orb).toMatch(/useWindowDrag\(undefined, \{ armOnControls: true, deadZonePx: 8 \}\)/)
    expect(orb).not.toMatch(/dragMovedRef|runOrbPillActivate/)
    expect(pill).toMatch(/onActivate=\{onExpand\}/)
    expect(pill).toMatch(/ariaLabel="Expand Métis"/)
    expect(app).toMatch(/onExpand=\{unminimize\}/)
    expect(app).toMatch(/setMinimized\(false\)/)
    expect(app).toMatch(/window\.toto\.minimize\(false\)/)
  })

  it('keeps 41 Circle/Jarvis rest window and hug floor, not 220 × lastBarHeight', () => {
    expect(CIRCLE_REST_HOST_PX).toBe(41)
    expect(circleRestWindowPx()).toBe(51)
    expect(minimizedCircleRestBounds({ layout: 'bar', style: 'obsidian' })).toEqual({
      width: 51,
      height: 51
    })
    expect(isCircleRestWrongSlab({ width: 220, height: 192 })).toBe(true)
    expect(overlayHugWidthFloor(true)).toBe(41 + 10)
    expect(overlayHugNextWidth({ reportedWidth: 41, maxWidth: 880, circleRest: true })).toBe(51)
    expect(overlayHugNextWidth({ reportedWidth: 41, maxWidth: 880, circleRest: false })).toBe(120)
    expect(index).toMatch(/minimizedCircleRestBounds/)
    expect(index).toMatch(/overlayHugNextWidth/)
    expect(index).not.toMatch(/const nextWidth = Math\.max\(120/)
  })

  it('expand/collapse uses a spring, not a hard cut', () => {
    expect(app).toMatch(/circleRestSpringAfterExpand/)
    expect(app).toMatch(/circleRestSpringClassName/)
    expect(app).toMatch(/commitCircleRestMinimize/)
    const css = readAppCss()
    expect(css).toMatch(/@keyframes circle-rest-expand/)
    expect(css).toMatch(/circle-rest-spring--expand/)
    expect(css).toMatch(/var\(--ease-spring\)/)
    expect(css).toMatch(/scale\(1\.02\)/)
    expect(app).toMatch(/circleRestSpringAfterCollapse/)
    expect(app).toMatch(/onBarMinimize/)
    expect(app).toMatch(/window\.toto\.minimize\(false\)\.then/)
    expect(app).toMatch(/window\.toto\.minimize\(true\)\.then/)
    expect(app).toMatch(/if \(overlayIdle\)/)
    expect(app).toMatch(
      /overlayIdle\s*\?\s*overlaySpringClassName\(overlaySpring, rightEdgePresentation \? 'right' : 'top'\)\s*:\s*circleRestSpringClassName\(circleRestSpring\)/
    )
  })

  it('Settings picker mounts the same Bar orbs, not a 22px CSS disc or Full Bar card', () => {
    const picker = readFileSync(join(root, 'components', 'OverlayOrbPicker.tsx'), 'utf8')
    const thinking = readFileSync(join(root, 'components', 'JarvisOrbButton.tsx'), 'utf8')
    const css = readAppCss()
    expect(picker).toMatch(/<JarvisOrbButton/)
    expect(picker).toMatch(/<ObsidianOrb/)
    expect(picker).toMatch(/preview/)
    expect(picker).not.toMatch(/Full bar/)
    expect(thinking).toMatch(/overlay-orb-diagram__jakub--live/)
    expect(thinking).toMatch(/overlay-orb-diagram__jakub-host/)
    expect(thinking).toMatch(/BrandThinkingOrb/)
    expect(thinking).toMatch(/<BrandThinkingOrb/)
    expect(thinking).not.toMatch(/from 'thinking-orbs'/)
    expect(css).toMatch(/\.overlay-orb-diagram--jakub \.overlay-orb-diagram__jakub--live/)
    expect(css).toMatch(/\.overlay-orb-diagram__jakub-host \{[\s\S]*?scale\(calc\(41 \/ 64\)\)/)
    expect(css).toMatch(/\.overlay-orb-diagram,\r?\n\.overlay-orb-diagram--jakub,[\s\S]*?height:\s*72px/)
    expect(css).not.toMatch(/\.overlay-orb-diagram__jakub \{[\s\S]*?width:\s*22px/)
    expect(css).not.toMatch(/\.overlay-orb-diagram__jakub \{[\s\S]*?radial-gradient/)
  })
})

describe('Settings chevron collapse clears gray slab', () => {
  it('onTogglePanel leaves settings with setViewRaw + windowMode(bar)', () => {
    const app = readAppSurface()
    expect(app).toMatch(/if \(!collapsed && view === 'settings'\)/)
    expect(app).toMatch(/setViewRaw\('answer'\)/)
    expect(app).toMatch(/window\.toto\.windowMode\('bar'\)/)
    expect(readFileSync(join(__dirname, './components/Bar.tsx'), 'utf8')).not.toMatch(/data-bar-chevron/)
  })
})
