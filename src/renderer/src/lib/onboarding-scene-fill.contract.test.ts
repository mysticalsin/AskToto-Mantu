// Scene containers sit on the kinetic bed. A fill is allowed on a form input, the
// selected-card state, and the quoted-line pill (that pill must stay WCAG AA).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { contrastRatio, textContrast, type Rgb, type Rgba } from '../../../test-helpers/right-edge-contrast'

const STYLE_FILES = [
  'onboarding-scenes.css',
  'onboarding-appearance.css',
  'onboarding-coach-showcase.css',
  'onboarding-stage.css'
]

/** Containers that group a scene. Not buttons, dots, the bed, or the quote pill. */
const SCENE_CONTAINERS = new Set([
  '.onboard-tell-card',
  '.onboard-act4',
  '.onboard-act4-heading',
  '.onboard-persona',
  '.onboard-persona:hover',
  '.onboard-interview-card',
  '.onboard-interview-chip',
  '.onboard-interview-chip:hover',
  '.onboard-coach-choice',
  '.onboard-coach-showcase__stage',
  '.onboard-coach-showcase__drawer',
  '.onboard-coach-showcase__transcript',
  '.onboard-appearance .overlay-chrome-card',
  '.onboard-appearance .overlay-chrome-card:hover:not(:disabled)',
  '.onboard-appearance-preview',
  '.onboard-appearance-preview__bar',
  '[data-setup-scene]',
  '[data-setup-scene] .glass-strong',
  '.onboard-root:has(.onboard-kinetic-grid) .onboard-tour-slot > *'
])

interface CssRule {
  selector: string
  body: string
}

function rendererRoot(): string {
  return process.env.ONBOARDING_FILL_ROOT ?? join(__dirname, '..')
}

function loadStyles(): string {
  return STYLE_FILES.map((file) => readFileSync(join(rendererRoot(), 'styles', file), 'utf8')).join('\n')
}

function experienceText(): string {
  const root = process.env.ONBOARDING_FILL_ROOT
  if (root) {
    const ext = ['t', 'sx'].join('')
    return readFileSync(join(root, 'components', `OnboardingExperience.${ext}`), 'utf8')
  }
  return readModuleSource(__dirname, '../components/OnboardingExperience').text
}

function cssRules(css: string): CssRule[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules: CssRule[] = []
  for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    rules.push({ selector: match[1].replace(/\s+/g, ' ').trim(), body: match[2] })
  }
  return rules
}

function selectorParts(selector: string): string[] {
  return selector
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

/** Form controls and the selected card may keep a fill. The quote pill is checked apart. */
function fillAllowed(part: string): boolean {
  if (/\b(?:input|textarea|select)\b/.test(part)) return true
  if (/is-selected|overlay-chrome-card--selected/.test(part)) return true
  return part === '.onboard-tell-quote' || part.startsWith('.onboard-tell-quote')
}

function isSceneContainer(part: string): boolean {
  if (fillAllowed(part)) return false
  if (SCENE_CONTAINERS.has(part)) return true
  for (const selector of SCENE_CONTAINERS) {
    if (part === `${selector}::before` || part === `${selector}::after`) return true
  }
  return false
}

function nonClearBackgrounds(body: string): string[] {
  const hits: string[] = []
  for (const match of body.matchAll(/background(?:-color|-image)?\s*:[^;]*;/gi)) {
    const value = match[0]
      .replace(/^background(?:-color|-image)?\s*:/i, '')
      .replace(/;\s*$/, '')
      .trim()
    if (value.length > 0 && !/^(transparent|none)$/i.test(value)) hits.push(value.replace(/\s+/g, ' '))
  }
  return hits
}

function sceneFillHits(css: string): string[] {
  const hits: string[] = []
  for (const rule of cssRules(css)) {
    if (!selectorParts(rule.selector).some(isSceneContainer)) continue
    for (const paint of nonClearBackgrounds(rule.body)) hits.push(`${rule.selector}: ${paint}`)
  }
  return hits
}

function ruleBody(css: string, selector: string): string {
  const rule = cssRules(css).find((item) => item.selector === selector)
  return rule?.body ?? ''
}

function hexRgb(hex: string): Rgb {
  const h = hex.replace('#', '')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

function parseRgba(value: string): Rgba | null {
  const match = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/i.exec(value)
  if (!match) return null
  const alpha = match[4] === undefined ? 1 : Number(match[4])
  return [Number(match[1]), Number(match[2]), Number(match[3]), alpha]
}

describe('onboarding scene containers have no filled panel', () => {
  it('rejects a container fill, and still allows an input, a selected card, and an empty sheet', () => {
    expect(sceneFillHits('')).toEqual([])
    expect(sceneFillHits('.onboard-tell-card { color: red; }')).toEqual([])
    expect(sceneFillHits('.onboard-tell-card { background: transparent; }')).toEqual([])
    expect(sceneFillHits('.onboard-tell-card { background: ; }')).toEqual([])
    expect(sceneFillHits('.onboard-tour-slot input { background: rgba(255, 255, 255, 0.4); }')).toEqual([])
    expect(sceneFillHits('.onboard-persona.is-selected { background: rgba(255, 255, 255, 0.2); }')).toEqual([])
    expect(sceneFillHits('.onboard-tell-quote { background: rgba(255, 255, 255, 0.2); }')).toEqual([])
    const flagged = sceneFillHits('.onboard-tell-card { background: rgba(255, 255, 255, 0.22); }')
    expect(flagged).toEqual(['.onboard-tell-card: rgba(255, 255, 255, 0.22)'])
    const pseudo = sceneFillHits('.onboard-act4-heading::before { background: rgba(196, 132, 252, 0.1); }')
    expect(pseudo.length).toBe(1)
    expect(sceneFillHits(loadStyles())).toEqual([])
  })

  it('does not paint a heading backdrop on any scene, including reduced motion', () => {
    const css = loadStyles()
    expect(css).not.toMatch(/\.onboard-act4-heading::before/)
    expect(css).not.toMatch(/\.onboard-act4-heading::after/)
    const heading = ruleBody(css, '.onboard-act4-heading')
    expect(heading.length).toBeGreaterThan(0)
    expect(heading).not.toMatch(/background/)
    expect(heading).not.toMatch(/overflow:\s*(hidden|clip)/)
    const reducedAt = css.lastIndexOf('@media (prefers-reduced-motion: reduce)')
    expect(reducedAt).toBeGreaterThan(-1)
    expect(css.slice(reducedAt)).not.toMatch(/onboard-act4-heading::/)
    expect(css).not.toMatch(/@media[^{}]*(?:win32|darwin|windows)/i)
  })

  it('sets Tell the room on the bed, with a mode-card hairline and an AA quote pill', () => {
    const css = loadStyles()
    const card = ruleBody(css, '.onboard-tell-card')
    expect(card).toMatch(/background:\s*transparent\s*;/)
    expect(card).toMatch(/backdrop-filter:\s*none\s*;/)
    expect(card).toMatch(/box-shadow:\s*none\s*;/)
    expect(card).toMatch(/border:\s*1px solid rgba\(255,\s*255,\s*255,\s*0\.16\)\s*;/)
    expect(card).not.toMatch(/blur\(/)
    expect(card).not.toMatch(/0\.22/)
    const pseudo = ruleBody(css, '.onboard-tell-card::before, .onboard-tell-card::after')
    expect(pseudo).toMatch(/content:\s*none\s*;/)
    expect(nonClearBackgrounds(pseudo)).toEqual([])
    const persona = ruleBody(css, '.onboard-persona')
    expect(persona).toMatch(/border:\s*1px solid rgba\(255,\s*255,\s*255,\s*0\.16\)\s*;/)
    const quote = ruleBody(css, '.onboard-tell-quote')
    expect(quote).toMatch(/font-size:\s*14px/)
    expect(quote).toMatch(/font-weight:\s*500/)
    const paint = parseRgba(/background:\s*([^;]+)/i.exec(quote)?.[1] ?? '')
    const ink = hexRgb('#ffffff')
    expect(paint).not.toBeNull()
    if (!paint) return
    expect(paint[3]).toBeGreaterThanOrEqual(0.16)
    const bed = hexRgb('#05010a')
    const wash = hexRgb('#1a0033')
    expect(textContrast([ink[0], ink[1], ink[2], 1], [paint], bed)).toBeGreaterThanOrEqual(4.5)
    expect(textContrast([ink[0], ink[1], ink[2], 1], [paint], wash)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(ink, bed)).toBeGreaterThanOrEqual(4.5)
    const tellFills = cssRules(css).flatMap((rule) => {
      const owned = selectorParts(rule.selector).filter((part) => part.startsWith('.onboard-tell-'))
      if (owned.length === 0 || owned.every(fillAllowed)) return []
      return nonClearBackgrounds(rule.body).map((item) => `${rule.selector}: ${item}`)
    })
    expect(tellFills).toEqual([])
    const experience = experienceText()
    const start = experience.indexOf('function TellTheRoomCard')
    const rest = experience.slice(start + 1)
    const end = rest.search(/\n(?:export )?function /)
    const fn = experience.slice(start, end === -1 ? undefined : start + 1 + end)
    expect(fn).toContain('className="onboard-tell-card"')
    expect(fn).not.toContain('onboard-glass')
  })
})
