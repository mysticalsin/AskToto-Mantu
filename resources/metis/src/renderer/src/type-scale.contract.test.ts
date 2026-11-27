import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../test-helpers/module-source'

/**
 * MF-48. Four steps for renderer classes in components, features and ui:
 * 11 meta, 12 caption, 13 body, 15 or 18 headings. Nothing under 11.
 * Onboarding stylesheets are not classes and stay outside this contract (E-8 left them).
 * Test fixtures are not product classes. `rounded-[10px]` is not a text size.
 */
const TYPE_SCALE_PX = new Set([11, 12, 13, 15, 18])
const TEXT_SIZE_CLASS = /(?<![A-Za-z0-9-])text-\[(\d+(?:\.\d+)?)px\]/g
const BRAIN_FONT_SIZE = /fontSize=\{\s*(\d+(?:\.\d+)?)\s*\}/g
const CSS_FONT_SIZE = /(?<![A-Za-z0-9-])font-size:\s*(\d+(?:\.\d+)?)px/g
const ROOTS = ['components', 'features', 'ui'] as const

function productionModules(rootName: string): string[] {
  const absRoot = join(__dirname, rootName)
  const out: string[] = []
  const walk = (rel: string): void => {
    for (const entry of readdirSync(join(absRoot, rel), { withFileTypes: true })) {
      const next = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        walk(next)
        continue
      }
      if (!/\.tsx?$/.test(entry.name) || /\.(?:test|spec)\.tsx?$/.test(entry.name)) continue
      out.push(`./${rootName}/${next.replace(/\.tsx?$/, '')}`)
    }
  }
  walk('')
  return out.sort()
}

/** Stylesheets under the renderer, excluding the approved onboarding sheets. */
function productionStylesheets(): string[] {
  const absRoot = __dirname
  const out: string[] = []
  const walk = (rel: string): void => {
    for (const entry of readdirSync(join(absRoot, rel), { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue
      const next = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        walk(next)
        continue
      }
      if (!entry.name.endsWith('.css') || entry.name.startsWith('onboarding')) continue
      out.push(next)
    }
  }
  walk('')
  return out.sort()
}

function lineOf(source: string, index: number): number {
  let line = 1
  for (let i = 0; i < index; i += 1) if (source.charCodeAt(i) === 10) line += 1
  return line
}

/** Class tokens that are not on the four-step scale. */
function offScaleTextClasses(source: string): string[] {
  const hits: string[] = []
  for (const match of source.matchAll(TEXT_SIZE_CLASS)) {
    const raw = match[1] ?? ''
    if (!TYPE_SCALE_PX.has(Number(raw))) {
      hits.push(`${lineOf(source, match.index ?? 0)}: text-[${raw}px]`)
    }
  }
  return hits
}

/** Brain chart labels use a numeric fontSize attribute, not a text class. */
function brainFontSizesUnder11(source: string): string[] {
  const hits: string[] = []
  for (const match of source.matchAll(BRAIN_FONT_SIZE)) {
    const raw = match[1] ?? ''
    if (Number(raw) < 11) hits.push(`${lineOf(source, match.index ?? 0)}: fontSize={${raw}}`)
  }
  return hits
}

/** Stylesheet text under 11px. Other properties (width, radius) are not text. */
function fontSizesUnder11(source: string): string[] {
  const hits: string[] = []
  for (const match of source.matchAll(CSS_FONT_SIZE)) {
    const raw = match[1] ?? ''
    if (Number(raw) < 11) hits.push(`${lineOf(source, match.index ?? 0)}: font-size: ${raw}px`)
  }
  return hits
}

function read(specifier: string): string {
  return readModuleSource(__dirname, specifier).text.replace(/\r\n/g, '\n')
}

function readStylesheet(rel: string): string {
  const text = ts.sys.readFile(join(__dirname, rel))
  if (text === undefined) throw new Error(`Could not read stylesheet ${rel}`)
  return text.replace(/\r\n/g, '\n')
}

describe('MF-48 renderer type scale', () => {
  const modules = ROOTS.flatMap(productionModules)

  it('scans ui primitives with components and features', () => {
    expect(modules).toEqual(expect.arrayContaining(['./ui/ConfirmSheet', './ui/ManagedChip', './ui/Section']))
  })

  it('sets no 9px or 10px text and uses only 11, 12, 13, 15, or 18', () => {
    expect(modules.length).toBeGreaterThan(200)
    const violations: string[] = []
    for (const specifier of modules) {
      for (const hit of offScaleTextClasses(read(specifier))) violations.push(`${specifier} ${hit}`)
    }
    expect(violations).toEqual([])
  })

  it('keeps brain labels at least 11px', () => {
    const brain = modules.filter((specifier) => /\/Brain(?:View|Bars)$/.test(specifier))
    expect(brain).toEqual(['./components/BrainBars', './components/BrainView'])
    const violations: string[] = []
    for (const specifier of brain) {
      const source = read(specifier)
      for (const hit of offScaleTextClasses(source)) violations.push(`${specifier} ${hit}`)
      for (const hit of brainFontSizesUnder11(source)) violations.push(`${specifier} ${hit}`)
    }
    expect(violations).toEqual([])
  })

  it('ignores non-text bracket sizes such as rounded-[10px]', () => {
    const sample = 'className="rounded-[10px] max-w-[110px] px-[10px] text-[11px]"'
    expect(offScaleTextClasses(sample)).toEqual([])
    expect(offScaleTextClasses('className="text-[10px] text-[9px]"')).toEqual(['1: text-[10px]', '1: text-[9px]'])
    expect(offScaleTextClasses('text-[16px] text-[12.5px] text-[11.5px] text-[13px]')).toEqual([
      '1: text-[16px]',
      '1: text-[12.5px]',
      '1: text-[11.5px]'
    ])
    expect(fontSizesUnder11('width: 10px;\nfont-size: 10px;\nborder-radius: 9px;')).toEqual(['2: font-size: 10px'])
  })

  it('keeps onboarding scene titles on the 18px heading E-8 used', () => {
    const titles = [
      ['./components/OnboardingCoachScene', 'm-0 text-[18px] font-semibold'],
      ['./components/OnboardingDemoScene', 'm-0 text-[18px] font-semibold'],
      ['./components/OnboardingExperience', 'm-0 text-[18px] font-semibold'],
      ['./components/OnboardingLicenseScene', 'm-0 text-[18px] font-semibold'],
      ['./components/OnboardingSetupFrame', 'm-0 shrink-0 text-[18px] font-semibold']
    ] as const
    for (const [specifier, needle] of titles) {
      expect(read(specifier), specifier).toContain(needle)
    }
    expect(read('./components/OnboardingWelcomeScene')).toContain('text-[15px] text-[color:var(--color-ink-2)]')
    expect(read('./components/OnboardingOperatorName')).toContain('text-[15px] font-semibold')
  })

  it('sets no font-size under 11px outside onboarding stylesheets', () => {
    const sheets = productionStylesheets()
    expect(sheets).toEqual(expect.arrayContaining(['styles/ask-widget.css', 'styles/base.css']))
    expect(sheets.some((rel) => rel.includes('onboarding'))).toBe(false)
    const violations: string[] = []
    for (const rel of sheets) {
      for (const hit of fontSizesUnder11(readStylesheet(rel))) violations.push(`${rel} ${hit}`)
    }
    expect(violations).toEqual([])
  })

  it('ships no merge conflict markers in the scanned modules', () => {
    const violations: string[] = []
    for (const specifier of modules) {
      const source = read(specifier)
      if (source.includes('<<<<<<<') || source.includes('>>>>>>>')) violations.push(specifier)
    }
    expect(violations).toEqual([])
  })

  it('keeps brain chips on 11px and the head chip-wash token', () => {
    const source = read('./components/BrainView')
    expect(source).not.toMatch(/text-\[9px\]/)
    expect(source).not.toMatch(/text-\[10px\]/)
    expect(source).not.toContain('rgba(255,255,255,0.05)')
    expect(source).toContain('var(--color-chip-wash)')
    expect(source).toContain('px-1.5 py-0.5 text-[11px] font-semibold')
    expect(source).toContain('px-2 py-0.5 text-[11px] font-semibold')
  })

  it('keeps the live-coach quote on 15px and the citation row', () => {
    const source = read('./components/live-coach/CueCard')
    expect(source).not.toContain('text-[16px]')
    expect(source).toContain('font-serif text-[15px]')
    expect(source).toContain('data-cue-citation')
    expect(source).toContain('max-w-[180px]')
  })

  it('maps the signed-in account status off 12.5px onto the 13px body step', () => {
    const source = read('./features/settings/MicrosoftAccountSection')
    expect(source).not.toContain('text-[12.5px]')
    expect(source).toContain('role="status" className="text-[13px]')
  })
})
