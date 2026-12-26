import { describe, expect, it } from 'vitest'
import baseline from '../../../../scripts/color-literal-baseline.json'
import { countHexLines, scanRenderer } from '../../../../scripts/check-color-literals.mjs'
import { readModuleSource } from '../../../test-helpers/module-source'

/** Hex-bearing lines outside tokens.css on rebase base c623a14af738ddad07825be45fae1319affe2a66. */
const BASE_HEX_LINES_OUTSIDE_TOKENS = 108
/** Sum of scripts/color-literal-baseline.json on that same base. */
const BASE_BASELINE_SUM = 89
const RAW = /#[0-9a-fA-F]{3,8}\b|rgba?\(/
const CLI_TOKENS = [
  '--color-cli-claude',
  '--color-cli-codex',
  '--color-cli-gemini',
  '--color-cli-cursor',
  '--color-cli-grok',
  '--color-cli-dust'
] as const

type Scanned = { path: string; text: string }

function lin(channel: number): number {
  const c = channel / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

function contrast(hex: string, against: string): number {
  const lum = (value: string): number => {
    const body = value.startsWith('#') ? value.slice(1) : value
    const rgb = [0, 2, 4].map((i) => Number.parseInt(body.slice(i, i + 2), 16))
    return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])
  }
  const a = lum(hex)
  const b = lum(against)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function hue(hex: string): number {
  const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(hex.slice(i + 1, i + 3), 16) / 255)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  if (d === 0) return 0
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return (h * 60 + 360) % 360
}

function braceBlock(css: string, start: number): string {
  const open = css.indexOf('{', start)
  let depth = 0
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1
    if (css[i] === '}') {
      depth -= 1
      if (depth === 0) return css.slice(open + 1, i)
    }
  }
  return ''
}

function cliDecls(block: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const match of block.matchAll(/(--color-cli-[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    out[match[1]] = match[2].toLowerCase()
  }
  return out
}

describe('MF-58 colour literals', () => {
  const files = scanRenderer() as Scanned[]

  it('Brain, the mark popover, ui and the right-edge sheet carry no raw colours', () => {
    for (const spec of ['./BrainView', './MarkMomentButton', './ui'] as const) {
      const { text } = readModuleSource(__dirname, spec)
      expect(text, spec).not.toMatch(RAW)
      expect(countHexLines(text), spec).toBe(0)
    }
    const sidecar = files.find((file) => file.path.endsWith('right-edge-sidecar.css'))
    expect(sidecar).toBeTruthy()
    expect(countHexLines(sidecar?.text ?? '')).toBe(0)
    expect(sidecar?.text ?? '').not.toMatch(RAW)
    expect(sidecar?.text ?? '').toMatch(/prefers-reduced-motion:\s*reduce/)
  })

  it('reports fewer hex lines than the base, and the ratchet baseline dropped', () => {
    const outside = files
      .filter((file) => !file.path.endsWith('tokens.css'))
      .reduce((sum, file) => sum + countHexLines(file.text), 0)
    expect(outside).toBeLessThan(BASE_HEX_LINES_OUTSIDE_TOKENS)
    const recorded = Object.values(baseline as Record<string, number>).reduce((sum, count) => sum + count, 0)
    expect(recorded).toBeLessThan(BASE_BASELINE_SUM)
    expect(baseline).not.toHaveProperty('src/renderer/src/styles/right-edge-sidecar.css')
  })
})

describe('MF-70 CLI palette contrast', () => {
  const css = (scanRenderer() as Scanned[]).find((file) => file.path.endsWith('tokens.css'))?.text ?? ''
  const theme = braceBlock(css, css.indexOf('@theme {'))
  const lightAt = css.indexOf('.design-capture {')
  const light = cliDecls(braceBlock(css, lightAt))
  const dark = cliDecls(theme)
  const darkCapture = cliDecls(braceBlock(css, css.indexOf('@media (prefers-color-scheme: dark)')))

  it('defines a distinct light and dark value for each of the six tools', () => {
    expect(Object.keys(dark).sort()).toEqual([...CLI_TOKENS].sort())
    expect(Object.keys(light).sort()).toEqual([...CLI_TOKENS].sort())
    expect(darkCapture).toEqual(dark)
    expect(new Set(Object.values(dark)).size).toBe(6)
    expect(new Set(Object.values(light)).size).toBe(6)
    for (const token of CLI_TOKENS) expect(dark[token]).not.toBe(light[token])
  })

  it('clears non-text contrast on the dark card and on the light capture card', () => {
    const darkSurfaces = ['291050', '14012a']
    const lightSurfaces = ['ffffff', 'f4f2f8']
    for (const token of CLI_TOKENS) {
      expect(dark[token], `${token} dark`).toMatch(/^#[0-9a-f]{6}$/)
      expect(light[token], `${token} light`).toMatch(/^#[0-9a-f]{6}$/)
    }
    for (const token of CLI_TOKENS) {
      for (const surface of darkSurfaces) {
        expect(contrast(dark[token], surface), `${token} on #${surface}`).toBeGreaterThanOrEqual(3)
      }
      for (const surface of lightSurfaces) {
        expect(contrast(light[token], surface), `${token} on #${surface}`).toBeGreaterThanOrEqual(3)
      }
    }
    const darkHues = CLI_TOKENS.map((token) => hue(dark[token])).sort((a, b) => a - b)
    for (let i = 0; i < darkHues.length; i += 1) {
      const gap = (darkHues[(i + 1) % darkHues.length] - darkHues[i] + 360) % 360
      expect(gap).toBeGreaterThanOrEqual(40)
    }
    for (const token of CLI_TOKENS) {
      const delta = Math.abs(hue(dark[token]) - hue(light[token]))
      expect(Math.min(delta, 360 - delta), token).toBeLessThanOrEqual(20)
    }
  })
})
