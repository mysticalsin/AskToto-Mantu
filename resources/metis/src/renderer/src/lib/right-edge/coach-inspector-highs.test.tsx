/**
 * Inspector Highs on the coach surface at bdadd05.
 * The live line belongs inside the open card. A parked drawer must not keep a second copy mounted.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RightEdgeSidecar } from '../../components/RightEdgeSidecar'

const css = readFileSync(join(__dirname, '../../styles/right-edge-sidecar.css'), 'utf8')
const tokens = readFileSync(join(__dirname, '../../tokens.css'), 'utf8')

/** sRGB relative luminance, then WCAG contrast. */
function contrast(fg: [number, number, number], bg: [number, number, number]): number {
  const lin = (channel: number): number => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  const L = (rgb: [number, number, number]): number => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])
  const a = L(fg)
  const b = L(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function hexRgb(tokenName: string): [number, number, number] {
  const match = tokens.match(new RegExp(`${tokenName}:\\s*#([0-9a-fA-F]{6})`))
  expect(match, tokenName).not.toBeNull()
  const hex = match?.[1] ?? '000000'
  return [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]
}

function ruleBlock(source: string, selector: string): string {
  const at = source.indexOf(selector)
  expect(at, selector).toBeGreaterThan(-1)
  return source.slice(at, source.indexOf('}', at))
}

function hiddenCoachPaint(source: string): { ink: [number, number, number]; fill: number } {
  const lightAt = source.indexOf('@media (prefers-color-scheme: light)')
  const light = lightAt === -1 ? '' : source.slice(lightAt)
  const lightCoach = light.includes('[data-coach-appearance="hidden"] .right-edge-sidecar__coach')
    ? ruleBlock(light, '[data-coach-appearance="hidden"] .right-edge-sidecar__coach')
    : ''
  const base = ruleBlock(source, '[data-coach-appearance="hidden"] .right-edge-sidecar__coach')
  const colorToken =
    /var\((--color-coach-ink(?:-on-light)?)\)/.exec(lightCoach)?.[1] ??
    /var\((--color-coach-ink(?:-on-light)?)\)/.exec(base)?.[1]
  expect(colorToken).toBeTruthy()
  const whiteAlpha = /rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*(0?\.\d+)\s*\)/.exec(lightCoach)
  const alphaSource = /rgba\(\s*16\s*,\s*10\s*,\s*28\s*,/.test(lightCoach) ? lightCoach : base
  const alpha = /rgba\(\s*16\s*,\s*10\s*,\s*28\s*,\s*(0?\.\d+)\s*\)/.exec(alphaSource)
  return {
    ink: hexRgb(colorToken ?? '--color-coach-ink'),
    fill: whiteAlpha ? 0 : Number(alpha?.[1] ?? '1')
  }
}

function overWhite(alpha: number): [number, number, number] {
  const chip: [number, number, number] = [16, 10, 28]
  const wall: [number, number, number] = [255, 255, 255]
  if (alpha <= 0) return wall
  return chip.map((channel, i) => Math.round(channel * alpha + wall[i] * (1 - alpha))) as [number, number, number]
}

const app = readFileSync(join(__dirname, '../../App.tsx'), 'utf8')

function coachSurface(source: string): string {
  const start = source.indexOf('if (coachSurface)')
  expect(start).toBeGreaterThan(-1)
  return source.slice(start, source.indexOf('const body:', start))
}

describe('parked drawer does not repeat the live line', () => {
  it('unmounts LiveCoachMount while the drawer is parked', () => {
    const block = coachSurface(app)
    const sidecarAt = block.indexOf('<RightEdgeSidecar')
    expect(sidecarAt).toBeGreaterThan(-1)
    // The cue is the card's meeting line, not a second panel beside the parked drawer.
    expect(block).toContain('currentMeeting=')
    expect(block).not.toContain('LiveCoachMount')
  })
})

describe('the card does not deny a meeting Know is quoting', () => {
  it('hides the not-started line when Know quotes this meeting', () => {
    const html = renderToStaticMarkup(
      <RightEdgeSidecar
        open
        onOpen={() => undefined}
        onClose={() => undefined}
        currentMeeting="We need the pilot by Friday"
      />
    )
    expect(html).toContain('Know')
    expect(html).toContain('From this meeting: We need the pilot by Friday')
    expect(html).not.toContain('The coach is ready when the meeting starts.')
  })

  it('keeps the not-started line when nothing has been said', () => {
    const html = renderToStaticMarkup(
      <RightEdgeSidecar open onOpen={() => undefined} onClose={() => undefined} />
    )
    expect(html).toContain('The coach is ready when the meeting starts.')
  })
})

describe('hidden light coach text', () => {
  it('clears 4.5:1 against the hidden glass on a light wall', () => {
    const paint = hiddenCoachPaint(css)
    const bg = overWhite(paint.fill)
    expect(contrast(paint.ink, bg)).toBeGreaterThanOrEqual(4.5)
    const light = css.slice(css.indexOf('@media (prefers-color-scheme: light)'))
    expect(light).toContain('var(--color-coach-ink-on-light)')
    expect(ruleBlock(light, '[data-coach-appearance="hidden"] .right-edge-sidecar__coach')).toContain(
      'var(--color-coach-ink-on-light)'
    )
  })
})
