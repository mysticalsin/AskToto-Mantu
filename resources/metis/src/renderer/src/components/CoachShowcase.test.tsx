import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { COACH_SHOWCASE_CLIPS, COACH_SHOWCASE_NOTE, coachShowcaseAt } from '../lib/coach-showcase'
import { CoachShowcase } from './CoachShowcase'
import { RightEdgeSidecar } from './RightEdgeSidecar'

const dock = (listening: boolean, liveNotice?: string): string =>
  renderToStaticMarkup(
    createElement(RightEdgeSidecar, {
      open: true,
      listening,
      liveNotice,
      onOpen: () => undefined,
      onClose: () => undefined
    })
  )

describe('coach showcase on the right edge (OVERLAY-AC-22)', () => {
  it('shows the first example, the chip, and no explaining sentence', () => {
    const html = renderToStaticMarkup(createElement(CoachShowcase, { surface: 'right-edge' }))
    const frame = coachShowcaseAt(0)
    expect(html).toContain('data-coach-showcase="right-edge"')
    expect(html).toContain('aria-label="Coach"')
    expect(html).toContain(frame.heading)
    expect(html).toContain(COACH_SHOWCASE_NOTE)
    expect(html).toContain(frame.clip.say)
    expect(html).toContain(frame.clip.chip)
    expect(html).not.toMatch(/Example of /)
    expect(html).toContain('aria-label="Previous clip"')
    expect(html).toContain('aria-label="Next clip"')
    expect(html).toContain('disabled')
    expect(html).not.toContain('aria-label="Next clip" disabled')
  })

  it('can render the same clips for an onboarding surface without a settings control', () => {
    const html = renderToStaticMarkup(createElement(CoachShowcase, { surface: 'onboarding' }))
    expect(html).toContain('data-coach-showcase="onboarding"')
    expect(html).toContain(COACH_SHOWCASE_CLIPS[0].say)
    expect(html).not.toMatch(/Settings|checkbox|type="radio"/)
  })

  it('mounts under the header while Listen is off and hides while Listen is on', () => {
    const shown = dock(false, 'Check the microphone.')
    const clipAt = shown.indexOf('data-coach-showcase="right-edge"')
    const noticeAt = shown.indexOf('Check the microphone.')
    expect(clipAt).toBeGreaterThan(-1)
    expect(noticeAt).toBeGreaterThan(clipAt)
    expect(shown).toContain(coachShowcaseAt(0).clip.say)

    const hidden = dock(true, 'Check the microphone.')
    expect(hidden).not.toContain('data-coach-showcase')
    expect(hidden).not.toContain(coachShowcaseAt(0).clip.say)
    expect(hidden).toContain('Check the microphone.')

    const parked = renderToStaticMarkup(
      createElement(RightEdgeSidecar, {
        open: false,
        listening: false,
        onOpen: () => undefined,
        onClose: () => undefined
      })
    )
    expect(parked).toContain('data-coach-showcase="right-edge"')
  })

  it('keeps a disabled control quiet and drops motion when the user asks for less', () => {
    const css = readFileSync(join(__dirname, '../styles/coach-card.css'), 'utf8')
    expect(css).toMatch(/\.coach-card__control:disabled\s*\{[^}]*opacity:\s*0\.45/)
    expect(css).toMatch(/@media \(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.coach-card\s*\{[^}]*animation:\s*none/)
  })
})
