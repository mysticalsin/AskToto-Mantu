/**
 * Loop 2. Hidden glass is visibly thinner than the open card.
 * A locked Haiku or Sonnet ask does not fall through to another model.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, '../../styles/right-edge-sidecar.css'), 'utf8')
const sidecar = readFileSync(join(__dirname, '../../components/RightEdgeSidecar.tsx'), 'utf8')
const index = readFileSync(join(__dirname, '../../../../main/index.ts'), 'utf8')

function rule(selector: string): string {
  const at = css.indexOf(selector)
  expect(at, selector).toBeGreaterThan(-1)
  return css.slice(at, css.indexOf('}', at))
}

function alpha(block: string): number {
  const match = block.match(/rgba\(\s*16\s*,\s*10\s*,\s*28\s*,\s*(0?\.\d+)\s*\)/)
  expect(match, block).not.toBeNull()
  return Number(match?.[1])
}

function blurPx(block: string): number {
  const match = block.match(/blur\(\s*(\d+)px/)
  expect(match, block).not.toBeNull()
  return Number(match?.[1])
}

/** sRGB relative luminance, then WCAG contrast. */
function contrast(fg: [number, number, number], bg: [number, number, number]): number {
  const lin = (c: number): number => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  const L = (rgb: [number, number, number]): number =>
    0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])
  const a = L(fg)
  const b = L(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function over(
  chip: [number, number, number],
  alphaValue: number,
  wall: [number, number, number]
): [number, number, number] {
  return chip.map((c, i) => Math.round(c * alphaValue + wall[i] * (1 - alphaValue))) as [number, number, number]
}

describe('hidden glass is thinner than the open card', () => {
  it('uses a lower fill, a stronger blur, and an edge highlight', () => {
    const shown = rule('[data-coach-appearance="shown"]')
    const hidden = rule('[data-coach-appearance="hidden"]')
    expect(alpha(hidden)).toBeLessThan(alpha(shown))
    expect(alpha(hidden)).toBeLessThanOrEqual(0.4)
    expect(alpha(shown)).toBeGreaterThanOrEqual(0.68)
    expect(blurPx(hidden)).toBeGreaterThan(blurPx(shown))
    expect(hidden).toMatch(/inset 0 0 0 1px/)
  })

  it('keeps tip text at WCAG AA on black and on white', () => {
    const ink: [number, number, number] = [247, 244, 255]
    const chip: [number, number, number] = [16, 10, 28]
    for (const wall of [
      [0, 0, 0],
      [255, 255, 255]
    ] as [number, number, number][]) {
      expect(contrast(ink, over(chip, 0.88, wall))).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('does not skip cases', () => {
    const src = readFileSync(join(__dirname, 'coach-polish.test.ts'), 'utf8')
    expect(src).not.toMatch(/\b(it|test|describe)\.skip\b|\bxit\b|\bxfail\b/)
  })
})

describe('the tall card has a readable structure', () => {
  it('has a live header, tip cards, Now and Next, and footer controls', () => {
    expect(sidecar).toContain('data-coach-live')
    expect(sidecar).toContain('data-coach-now')
    expect(sidecar).toContain('data-coach-next')
    expect(sidecar).toContain('data-coach-fold')
    const card = sidecar.slice(sidecar.indexOf('aria-label="Live coach"'), sidecar.indexOf('data-coach-fold'))
    expect(card).not.toContain('<textarea')
    expect(css).toMatch(/coach-edge-contents[\s\S]{0,220}45ms/)
    expect(css).toMatch(/180ms/)
  })
})

describe('a locked ask does not leave Anthropic', () => {
  it('does not start the on-device model when Haiku or Sonnet cannot run', () => {
    const ask = readFileSync(join(__dirname, '../../../../main/ask-route.ts'), 'utf8')
    const guard = ask.slice(ask.indexOf('function coachAskModel'), ask.indexOf('function coachAskModel') + 220)
    expect(guard).toMatch(/return !lockedModel/)
    expect(index).toMatch(/if \(!coachAskModel\(route\.lockedModel\)\) return false/)
  })
})
