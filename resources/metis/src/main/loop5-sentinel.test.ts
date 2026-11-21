/**
 * Loop 5. Each finding fails until the fix lands.
 * No skip. Boundaries are the 12px gap and the CLI-to-API order.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { planAsk, type AskPlanInput } from './ask-route'
import { setKeyPresence } from './key-presence'
import { COACH_BAR_GAP, coachWindowBounds, rectsOverlap } from '@shared/coach-edge'

const index = readFileSync(join(__dirname, 'index.ts'), 'utf8')
const askRoute = readFileSync(join(__dirname, 'ask-route.ts'), 'utf8')
const coachWin = readFileSync(join(__dirname, 'windows/coach-window.ts'), 'utf8')
const sidecar = readFileSync(join(__dirname, '../renderer/src/components/RightEdgeSidecar.tsx'), 'utf8')
const hook = readFileSync(join(__dirname, '../renderer/src/lib/right-edge/use-coach-panel.ts'), 'utf8')

const settings = (over: Record<string, unknown> = {}): AskPlanInput['settings'] =>
  ({
    thinkingMode: 'auto',
    cliConnected: {},
    routingMode: 'auto',
    localLlm: { enabled: false, fallback: false, useFor: {} },
    provider: 'openai',
    ...over
  }) as unknown as AskPlanInput['settings']

describe('loop 5 sentinel', () => {
  it('D-1 names the fallback provider in the existing notice', () => {
    const hop = index.slice(index.indexOf('retrySurfaceAfterCli'), index.indexOf('failover(attempted.concat'))
    expect(hop).toContain('lastFailoverNotice')
    expect(sidecar).not.toContain('Claude Haiku, or Sonnet when Extra hard thinking is on.')
    expect(sidecar).toContain('data-route-model')
  })

  it('D-2 reads saved Anthropic key presence and prefers it over the company provider', () => {
    expect(askRoute).not.toMatch(/hasAnthropicKey:\s*false/)
    setKeyPresence((id) => id === 'anthropic')
    const plan = planAsk({
      req: { id: 'a', mode: 'answer', prompt: 'hi', history: [] } as AskPlanInput['req'],
      settings: settings({ provider: 'cloudflare', cliConnected: { 'claude-cli': true } }),
      allowed: null,
      orgAllowed: null,
      policy: null
    })
    expect(plan.surfaceInput?.hasAnthropicKey).toBe(true)
    setKeyPresence(() => false)
  })

  it('D-3 keeps one provider for a non-CLI seat so hedge and failover stay off', () => {
    setKeyPresence(() => false)
    const plan = planAsk({
      req: { id: 'a', mode: 'answer', prompt: 'What time is it?', history: [] } as AskPlanInput['req'],
      settings: settings({ provider: 'openai', cliConnected: {} }),
      allowed: null,
      orgAllowed: null,
      policy: null
    })
    expect(plan.surfaceProvider).toBe('openai')
    expect(plan.lockedModel).toBeTruthy()
    expect(String(plan.lockedModel).toLowerCase()).not.toContain('opus')
  })

  it('CC-1 applies content protection to the coach window on settings save', () => {
    const save = index.slice(index.indexOf('if (\'launchAtLogin\' in p)'))
    const before = index.slice(0, index.indexOf('if (\'launchAtLogin\' in p)'))
    const guard = before.lastIndexOf('win?.setContentProtection(contentProtectionOn())')
    expect(before.slice(guard, guard + 220)).toContain('syncCoachContentProtection')
    expect(save.length).toBeGreaterThan(0)
  })

  it('CC-2 does not arm the whole window while coaching is on', () => {
    expect(hook).not.toMatch(/coachEdgeHit\?\.\(inside && state\.enabled\)/)
    expect(hook).toContain('data-coach-hit')
  })

  it('CC-3 lets an org model pin replace the surface lock', () => {
    expect(index).not.toMatch(/if \(!route\.lockedModel && def\.kind !== 'cli'/)
  })

  it('CC-9 keeps consent outside the drawer that hides when folded', () => {
    const drawer = sidecar.indexOf('aria-hidden={!open')
    const stay = sidecar.indexOf('data-coach-consent-stay')
    expect(stay).toBeGreaterThan(-1)
    expect(stay).toBeGreaterThan(drawer)
    expect(sidecar.slice(stay, stay + 400)).toContain('Recording consent stays visible while coaching is on.')
    expect(sidecar.slice(stay, stay + 400)).toContain('data-coach-live')
  })

  it('D-6 places the coach below the bar by the 12px gap', () => {
    expect(coachWin).toMatch(/coachWindowBounds\([\s\S]{0,120}getBarBottom/)
    const display = { x: 0, y: 0, width: 1440, height: 900 }
    const barBottom = 28 + 86
    const coach = coachWindowBounds(display, 'open', barBottom)
    expect(coach.y).toBe(barBottom + COACH_BAR_GAP)
    expect(coach.y - barBottom).toBe(12)
    expect(rectsOverlap(coach, { x: 280, y: 28, width: 880, height: 86 })).toBe(false)
  })

  it('does not skip cases', () => {
    const src = readFileSync(join(__dirname, 'loop5-sentinel.test.ts'), 'utf8')
    expect(src).not.toMatch(/\b(it|test|describe)\.skip\b|\bxit\b|\bxfail\b/)
  })
})
