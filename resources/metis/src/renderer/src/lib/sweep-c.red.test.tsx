/**
 * Sweep C red tests (performance and full-flow completeness).
 * These describe the contract the Linux sweep found broken on preview-v5 e70a5918.
 * They fail on this tree. Do not skip, xfail, or todo them. Do not loosen them to match the defect.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { CLI_SONNET } from '@shared/interactive-surface-model'
import { PORTAL_CF_DEEPSEEK_PRO } from '@shared/ask-routing'
import type { PublicSettings } from '@shared/ipc'

vi.mock('../../../main/on-device-intent', () => ({ onDeviceAskRefusal: () => null }))

import { planAsk, type AskPlanInput } from '../../../main/ask-route'
import { cloudCoachModel } from '../features/live-coach/LiveCoachSettings'

const ROOT = join(__dirname, '../../../..')
const src = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

const settings = (over: Record<string, unknown> = {}): AskPlanInput['settings'] =>
  ({
    thinkingMode: 'never',
    cliConnected: {},
    routingMode: 'auto',
    localLlm: { enabled: false, fallback: false, useFor: {} },
    provider: 'cloudflare',
    extraHardThinking: false,
    ...over
  }) as unknown as AskPlanInput['settings']

const HARD = 'Explain why we should rewrite the architecture and compare the trade-offs in detail before the proposal.'

function planFor(mode: 'answer' | 'suggest', over: Record<string, unknown> = {}) {
  return planAsk({
    req: { id: 'sweep-c', mode, prompt: HARD, history: [] } as AskPlanInput['req'],
    settings: settings(over),
    allowed: null,
    orgAllowed: null,
    policy: null
  })
}

describe('sweep C: extra hard thinking is the only heavier switch', () => {
  it('a hard top-bar ask uses the heavier company model when Extra hard thinking is off', () => {
    const plan = planFor('answer')
    expect(plan.unavailable).toBeNull()
    expect(plan.lockedModel).toBe(PORTAL_CF_DEEPSEEK_PRO)
  })

  it('a hard coach ask uses Sonnet when Extra hard thinking is off and the CLI is connected', () => {
    const plan = planFor('suggest', { cliConnected: { 'claude-cli': true } })
    expect(plan.lockedModel).toBe(CLI_SONNET)
  })

  it('the coach model line names the model a hard ask will actually lock', () => {
    const seat = {
      extraHardThinking: false,
      provider: 'cloudflare',
      cliConnected: {}
    } as PublicSettings
    const plan = planFor('answer')
    expect(cloudCoachModel(seat, HARD)).toContain(plan.lockedModel)
  })
})

describe('sweep C: coach scenarios', () => {
  it('sales, recruitment, and proposal are real coach states, and Next is not a fixed sentence', () => {
    const sidecar = src('src/renderer/src/components/RightEdgeSidecar.tsx')
    const next = sidecar.slice(sidecar.indexOf('data-coach-next'), sidecar.indexOf('coach-edge-foot'))
    expect(next).not.toContain('A shorter next step lands after this one.')
    expect(sidecar).toContain('data-coach-scenario="sales"')
    expect(sidecar).toContain('data-coach-scenario="recruitment"')
    expect(sidecar).toContain('data-coach-scenario="proposal"')
    expect(sidecar).toContain('data-coach-fallback="new-account"')
  })
})

describe('sweep C: the coach window shows the live coach', () => {
  it('the coach surface mounts the live cue panel', () => {
    const app = src('src/renderer/src/App.tsx')
    const block = app.slice(
      app.indexOf('if (coachSurface)'),
      app.indexOf('const body:', app.indexOf('if (coachSurface)'))
    )
    expect(block).not.toContain('LiveCoachMount')
    expect(block).toContain('currentMeeting=')
  })
})

describe('sweep C: the coach model line matches a non-cloudflare seat', () => {
  it('an OpenAI seat names the model the top bar will lock', () => {
    const seat = {
      extraHardThinking: false,
      provider: 'openai',
      cliConnected: {}
    } as PublicSettings
    const plan = planAsk({
      req: { id: 'sweep-c', mode: 'answer', prompt: 'What time is the standup?', history: [] } as AskPlanInput['req'],
      settings: settings({ provider: 'openai' }),
      allowed: null,
      orgAllowed: null,
      policy: null
    })
    expect(plan.surfaceProvider).toBe('openai')
    expect(plan.lockedModel).toBeTruthy()
    expect(cloudCoachModel(seat)).toContain(String(plan.lockedModel))
  })
})

describe('sweep C: coach pointer hits are not sent on every move', () => {
  it('coachEdgeHit is sent only when the hit changes', () => {
    const hook = src('src/renderer/src/lib/right-edge/use-coach-panel.ts')
    const onMove = hook.slice(hook.indexOf('const onMove'), hook.indexOf("window.addEventListener('pointermove'"))
    expect(onMove.indexOf('if (hit === over) return')).toBeGreaterThan(-1)
    expect(onMove.indexOf('if (hit === over) return')).toBeLessThan(onMove.indexOf('coachEdgeHit'))
  })
})

describe('sweep C red file', () => {
  it('does not skip, xfail, or todo', () => {
    const self = readFileSync(new URL(import.meta.url), 'utf8')
    expect(self).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(|\.fails\(/)
  })
})
