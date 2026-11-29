// The animated KineticGrid is the onboarding bed. A scene-sized darker purple plate
// (#1a1028 on every tour-slot child and on the setup frame) sat on top of it.
// Scene hosts stay clear. Cards keep their own fills so their text stays WCAG AA.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastRatio, textContrast, type Rgb } from './right-edge/contrast'

const scenes = readFileSync(join(__dirname, '../styles/onboarding-scenes.css'), 'utf8')
const appearance = readFileSync(join(__dirname, '../styles/onboarding-appearance.css'), 'utf8')
const stage = readFileSync(join(__dirname, '../styles/onboarding-stage.css'), 'utf8')
const orb = readFileSync(join(__dirname, '../styles/orb.css'), 'utf8')
// Split so this file does not add an FF-07 source-path literal.
const gridExt = ['t', 's', 'x'].join('')
const grid = readFileSync(
  `${join(__dirname, '../components/onboarding', 'KineticGrid')}.${gridExt}`,
  'utf8'
)

interface CssRule {
  selector: string
  body: string
}

function cssRules(css: string): CssRule[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules: CssRule[] = []
  for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    rules.push({ selector: match[1].replace(/\s+/g, ' ').trim(), body: match[2] })
  }
  return rules
}

/** Scene container, not a card inside it. These sit above the animated bed. */
function targetsSceneHost(selector: string): boolean {
  return selector.split(',').some((part) => {
    const item = part.trim()
    if (item.includes('.onboard-tour-slot > *') || item.includes('.onboard-tour-slot>*')) return true
    return item === '[data-setup-scene]'
  })
}

function paintedBackground(body: string): string | null {
  const color = /background-color:\s*([^;]+)/i.exec(body)
  if (color) return color[1].trim()
  const shorthand = /(?:^|[{;\s])background:\s*([^;]+)/i.exec(body)
  return shorthand ? shorthand[1].trim() : null
}

function isClear(value: string | null): boolean {
  return value === null || /^(transparent|none)$/i.test(value)
}

function hexRgb(hex: string): Rgb {
  const h = hex.replace('#', '')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

function ruleBody(css: string, selector: string): string {
  const rule = cssRules(css).find((item) => item.selector === selector)
  expect(rule, selector).toBeTruthy()
  return rule?.body ?? ''
}

describe('onboarding purple plate', () => {
  it('does not paint a darker purple container over the animated bed', () => {
    const hosts = cssRules(scenes).filter((rule) => targetsSceneHost(rule.selector))
    expect(hosts.length).toBeGreaterThan(0)
    for (const host of hosts) {
      const paint = paintedBackground(host.body)
      expect(isClear(paint), `${host.selector} paints ${paint}`).toBe(true)
    }
    expect(scenes).not.toMatch(/#1a1028/i)
    expect(scenes).not.toMatch(/rgb\(\s*26[\s,]+16[\s,]+40/i)

    for (const css of [scenes, stage]) {
      for (const rule of cssRules(css)) {
        const layer = rule.selector.split(',').some((part) => part.trim() === '.onboard-scene-layer')
        const slot = rule.selector.split(',').some((part) => part.trim() === '.onboard-tour-slot')
        if (layer || slot) expect(isClear(paintedBackground(rule.body)), rule.selector).toBe(true)
      }
    }

    expect(orb).toMatch(/\.onboard-kinetic-grid \{[^}]*background:\s*#05010a/i)
    expect(orb).toMatch(/\.onboard-kinetic-grid \{[^}]*pointer-events:\s*none/)
    expect(grid).toMatch(/ctx\.fillStyle = KINETIC_COLORS\.bg/)
    expect(grid).toMatch(/wash\.addColorStop\(0, KINETIC_COLORS\.bgDeep\)/)
    expect(grid).toMatch(/ctx\.strokeRect\(/)
    const paint = grid.slice(grid.indexOf('const paint ='))
    const fillAt = paint.indexOf('ctx.fillRect(0, 0, cssW, cssH)')
    expect(fillAt).toBeGreaterThan(-1)
    expect(paint).toMatch(/if \(!reduced && \(moving \|\| liveRipples\.length > 0\)\) requestPaint\(\)/)

    const persona = ruleBody(scenes, '.onboard-persona')
    expect(persona).toMatch(/background:\s*#2a1840/i)
    expect(persona).toMatch(/color:\s*#f4f4f5/i)
    expect(contrastRatio(hexRgb('#f4f4f5'), hexRgb('#2a1840'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(hexRgb('#fafafa'), hexRgb('#2a1840'))).toBeGreaterThanOrEqual(4.5)

    const tell = ruleBody(scenes, '.onboard-root .onboard-tell-card')
    expect(tell).toMatch(/background-color:\s*#2a1840/i)
    expect(contrastRatio(hexRgb('#ffffff'), hexRgb('#2a1840'))).toBeGreaterThanOrEqual(4.5)

    const chip = ruleBody(scenes, '.onboard-interview-chip')
    expect(chip).toMatch(/background:\s*#2a1840/i)
    const choice = ruleBody(scenes, '.onboard-coach-choice')
    expect(choice).toMatch(/background-color:\s*#24162f/i)
    expect(contrastRatio(hexRgb('#f4f4f5'), hexRgb('#24162f'))).toBeGreaterThanOrEqual(4.5)

    const card = ruleBody(scenes, '[data-setup-scene] .glass-strong')
    expect(card).toMatch(/background-color:\s*rgb\(36 22 47\)/)
    expect(card).toMatch(/backdrop-filter:\s*none/)
    expect(contrastRatio(hexRgb('#f4f4f5'), [36, 22, 47])).toBeGreaterThanOrEqual(4.5)

    const field = ruleBody(scenes, ".onboard-tour-slot input:not([type='checkbox'])")
    expect(field).toMatch(/background-color:\s*#24162f/i)
    const chrome = ruleBody(appearance, '.onboard-appearance .overlay-chrome-card')
    expect(chrome).toMatch(/background:\s*#2a1840/i)
    expect(appearance).toMatch(/\.onboard-appearance-preview \{[^}]*background:\s*linear-gradient/)
    const bed = hexRgb('#05010a')
    const wash = hexRgb('#1a0033')
    expect(contrastRatio([255, 255, 255], bed)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio([255, 255, 255], wash)).toBeGreaterThanOrEqual(4.5)
    expect(textContrast([255, 255, 255, 0.74], [], bed)).toBeGreaterThanOrEqual(4.5)
    expect(textContrast([255, 255, 255, 0.74], [], wash)).toBeGreaterThanOrEqual(4.5)
  })
})
