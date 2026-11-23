/**
 * Loop 10. Inspector findings that were still open, plus the -latest Opus ids.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { holdTierClass } from '@shared/providers'
import { coachWindowBounds, rectsOverlap, reduceCoachEdge, initialCoachEdge } from '@shared/coach-edge'
import { PROVIDERS } from '@shared/providers'

const sidecar = readFileSync(join(__dirname, '../components/RightEdgeSidecar.tsx'), 'utf8')
const coachWin = readFileSync(join(__dirname, '../../../main/windows/coach-window.ts'), 'utf8')
const app = readFileSync(join(__dirname, '../App.tsx'), 'utf8')
const css = readFileSync(join(__dirname, '../styles/right-edge-sidecar.css'), 'utf8')

const LATEST = ['claude-3-opus-latest', 'claude-opus-latest', 'opus-latest', 'CLAUDE-3-OPUS-LATEST', 'OPUS-LATEST']

describe('L-1 latest Opus ids', () => {
  it('refuses claude-3-opus-latest, claude-opus-latest, and opus-latest in any case', () => {
    for (const id of LATEST) {
      expect(holdTierClass('dust', 'base', 'agent_a', id), id).not.toMatch(/opus/i)
    }
  })

  it('keeps purpose and sales-opus-agent', () => {
    expect(holdTierClass('dust', 'base', 'purpose', 'purpose')).toBe('purpose')
    expect(holdTierClass('dust', 'base', 'sales-opus-agent', 'sales-opus-agent')).toBe('sales-opus-agent')
  })
})

describe('I-2 the ask handler chooses the processor', () => {
  it('runs planAsk and then the primary choice, and a screenshot stays off Anthropic', async () => {
    const routeMod = await import('../../../main/ask-route')
    expect(typeof routeMod.selectAskPrimary).toBe('function')
    const primary = routeMod.selectAskPrimary({
      surfaceProvider: 'anthropic',
      localPrimaryEligible: false,
      localVisionRequired: true,
      providerOverride: 'openai',
      allowed: null,
      activeProvider: 'cloudflare'
    })
    expect(primary).toBe('local')
    expect(primary).not.toBe('anthropic')
    expect(primary).not.toBe('cloudflare')
  })
})

describe('inspector layout and labels', () => {
  it('does not use a Now, Next, or Hold layout', () => {
    const card = sidecar.slice(sidecar.indexOf('aria-label="Live coach"'), sidecar.indexOf('data-coach-fold'))
    expect(card).not.toMatch(/>\s*Now\s*</)
    expect(card).not.toMatch(/>\s*Next\s*</)
    expect(card).not.toMatch(/>\s*Hold\s*</)
  })

  it('places the coach under the bar at menu-bar and notch insets', () => {
    for (const scale of [1, 1.25, 1.5, 2]) {
      for (const inset of [0, 25, 39]) {
        const barHeight = Math.round(86 * scale)
        const display = { x: 0, y: 0, width: 1440, height: 1200 }
        const bar = { x: 280, y: inset, width: 880, height: barHeight }
        const coach = coachWindowBounds(display, 'open', bar.y + bar.height)
        expect(coach.y).toBe(bar.y + bar.height + 12)
        expect(rectsOverlap(coach, bar)).toBe(false)
      }
    }
    expect(rectsOverlap({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 })).toBe(true)
    expect(coachWin).toMatch(/workArea\.y \+ getBarBottom\(\)/)
    expect(coachWin).not.toMatch(/display\.y \+ getBarBottom\(\)/)
  })

  it('does not paint the cue card or the consent line while parked', () => {
    const coach = app.slice(
      app.indexOf('if (coachSurface)'),
      app.indexOf('const body:', app.indexOf('if (coachSurface)'))
    )
    expect(coach).not.toContain('LiveCoachMount')
    expect(coach).toContain('currentMeeting=')
    expect(css).toMatch(/not\(\.right-edge-sidecar--open\)[\s\S]{0,220}visibility:\s*hidden/)
    expect(css).not.toMatch(/\.coach-consent-stay \{[^}]*visibility:\s*visible/)
  })

  it('names the processor instead of the raw id', () => {
    expect(app).not.toContain('Using ${settings.lastFailover.to}')
    expect(PROVIDERS.cloudflare.label).toBe('Cloudflare · AI Gateway')
    expect(PROVIDERS.cloudflare.label).not.toBe('cloudflare')
  })

  it('a pin stays visible through leave, tick, and peek', () => {
    let state = reduceCoachEdge({ ...initialCoachEdge, enabled: true, phase: 'strip' }, { type: 'enter' })
    state = reduceCoachEdge(state, { type: 'pin' })
    state = reduceCoachEdge(state, { type: 'leave', at: 0 })
    state = reduceCoachEdge(state, { type: 'tick', at: 10_000 })
    state = reduceCoachEdge(state, { type: 'peek', at: 0 })
    state = reduceCoachEdge(state, { type: 'tick', at: 20_000 })
    expect(state.phase).toBe('pinned')
  })
})
