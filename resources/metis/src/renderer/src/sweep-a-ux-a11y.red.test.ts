/**
 * Sweep A red tests (UX polish, motion, WCAG 2.2 AA).
 * Each case describes the release contract and fails on preview-v5.
 * Do not skip, xfail, or weaken these assertions.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '../../..')
const src = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

function sliceFrom(text: string, start: string, length: number): string {
  const at = text.indexOf(start)
  expect(at, start).toBeGreaterThan(-1)
  return text.slice(at, at + length)
}

function lin(channel: number): number {
  const s = channel / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

function contrast(fg: [number, number, number], bg: [number, number, number]): number {
  const L = (rgb: [number, number, number]): number => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])
  const a = L(fg)
  const b = L(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function over(fg: [number, number, number], alpha: number, bg: [number, number, number]): [number, number, number] {
  return fg.map((channel, i) => Math.round(channel * alpha + bg[i] * (1 - alpha))) as [number, number, number]
}

/**
 * Ask-field ink on the widget glass at a transparency scale.
 * Layers match .aw-widget: white tint, glass fill, then the scrim, over white.
 * Ink here is white at 0.86. The live placeholder is ink-3 (0.74), which measured 1.97:1
 * at scale 0.3. This check uses the brighter ink and still fails at the slider minimum.
 */
function askFieldContrast(scale: number): number {
  const white: [number, number, number] = [255, 255, 255]
  const scrim = over([13, 4, 28], 0.68 * scale, white)
  const fill = over([34, 14, 60], 0.6 * scale, scrim)
  const tint = over(white, 0.06, fill)
  const ink = over(white, 0.86, tint)
  return contrast(ink, tint)
}

describe('sweep A UX and WCAG 2.2 AA contracts', () => {
  it('moves focus into the coach when the rail is opened from the keyboard', () => {
    const effect = sliceFrom(src('src/renderer/src/components/RightEdgeSidecar.tsx'), 'useLayoutEffect', 600)
    expect(effect).toMatch(/coachRef\.current\?\.focus\(/)
  })

  it('keeps the recording-consent line inside the coach drawer instead of over the Next card', () => {
    const sidecar = src('src/renderer/src/components/RightEdgeSidecar.tsx')
    const stay = sidecar.indexOf('className="coach-consent-stay"')
    const drawerEnd = sidecar.lastIndexOf('</aside>')
    expect(stay).toBeGreaterThan(-1)
    expect(drawerEnd).toBeGreaterThan(-1)
    expect(stay).toBeLessThan(drawerEnd)
  })

  it('focuses Acknowledge when the pre-capture consent banner opens', () => {
    const reminder = src('src/renderer/src/components/RecordingConsentReminder.tsx')
    expect(reminder).toMatch(/\.focus\(/)
  })

  it('traps Tab inside the cloud speech dialog and cancels on Escape', () => {
    const dialog = src('src/renderer/src/components/CloudSpeechConsentDialog.tsx')
    expect(dialog).toMatch(/Escape/)
    expect(dialog).toMatch(/Tab/)
  })

  it('does not say “system audio audio” in the cloud speech consent sentence', () => {
    const dialog = src('src/renderer/src/components/CloudSpeechConsentDialog.tsx')
    expect(dialog).not.toMatch(/trackNames\.join\(' and '\)\} audio/)
  })

  it('traps Tab inside the skip-setup dialog', () => {
    const skip = src('src/renderer/src/components/OnboardingSkip.tsx')
    expect(skip).toMatch(/key === 'Tab'/)
  })

  it('hides Allow access on the local agenda mock-up after a denial', () => {
    const file = join(ROOT, 'docs/local-pim/mockup/index.html')
    expect(existsSync(file), file).toBe(true)
    const html = readFileSync(file, 'utf8')
    const denied = html.slice(html.indexOf('data-id="denied"'), html.indexOf('data-id="missing"'))
    expect(denied).not.toContain('class="allow"')
  })

  it('keeps ask-field text at 4.5:1 when overlay transparency is at its minimum', () => {
    const settings = src('src/renderer/src/features/settings/SettingsRoot.tsx')
    const block = sliceFrom(settings, 'aria-label="Overlay transparency"', 400)
    const min = Number(block.match(/min=\{([0-9.]+)\}/)?.[1])
    expect(min).toBeGreaterThan(0)
    expect(askFieldContrast(min)).toBeGreaterThanOrEqual(4.5)
  })

  it('hides toolbar tooltips from the accessibility tree', () => {
    const bar = src('src/renderer/src/components/Bar.tsx')
    const tip = sliceFrom(bar, 'pointer-events-none absolute top-1.5', 500)
    expect(tip).toMatch(/aria-hidden="true"/)
  })

  it('does not paint Browse files in the failing primary purple', () => {
    const modes = src('src/renderer/src/features/settings/PersonalizeModes.tsx')
    const button = modes.slice(modes.indexOf('Browse files') - 280, modes.indexOf('Browse files'))
    expect(button).not.toMatch(/--cl-primary/)
    expect(button).toMatch(/--color-accent-text/)
  })

  it('pauses the recording dot when the meeting is paused', () => {
    const css = src('src/renderer/src/styles/base.css')
    const rule = sliceFrom(css, '.rec-dot {', 220)
    expect(rule).toMatch(/animation-play-state/)
    expect(css).toMatch(/\.rec-dot\[data-paused='true'\][\s\S]{0,120}animation-play-state:\s*paused/)
  })

  it('exposes a long agenda title without clipping it to an ellipsis', () => {
    const agenda = src('src/renderer/src/components/AgendaView.tsx')
    const line = agenda.split('\n').find((row) => row.includes('{ev.subject}'))
    expect(line).toBeTruthy()
    expect(line).not.toMatch(/truncate/)
  })
})
