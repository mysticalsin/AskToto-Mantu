/**
 * Loop 11. The panel fills the work area, and coach copy never prints a raw mode id.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { coachWindowBounds } from '@shared/coach-edge'
import { holdTierClass } from '@shared/providers'
import { coachNextFrom } from '../features/live-coach/coach-next'
import { planAsk, type AskPlanInput } from '../../../main/ask-route'

const sidecar = readFileSync(join(__dirname, '../components/RightEdgeSidecar.tsx'), 'utf8')

const RAW_MODES = [
  'general',
  'sales',
  'recruiting',
  'interview',
  'proposal',
  'cold-call',
  'meeting',
  'negotiation',
  'presentation',
  'support'
]

describe('the coach fills the work area', () => {
  it('spans from below the top bar to near the bottom', () => {
    const display = { x: 0, y: 0, width: 1440, height: 900 }
    const coach = coachWindowBounds(display, 'open', 111)
    expect(coach.y).toBe(123)
    expect(coach.y + coach.height).toBe(880)
    expect(coach.height).toBeGreaterThan((900 * 2) / 3)
  })
})

describe('coach copy and cards', () => {
  it('never renders a raw mode id', () => {
    for (const mode of RAW_MODES) {
      const card = coachNextFrom({ mode })
      const text = [card?.text ?? '', ...(card?.cards ?? []).map((item) => item.text)].join(' ')
      expect(text, mode).not.toMatch(new RegExp(`\\b${mode}\\b`, 'i'))
    }
  })

  it('shows the new-account cards before a scenario exists', () => {
    const card = coachNextFrom({})
    expect(card?.fallback).toBe('new-account')
    expect(card?.cards.length).toBeGreaterThanOrEqual(3)
  })

  it('shows three or four proactive cards on the new-account fallback', () => {
    const card = coachNextFrom({ mode: 'general' })
    expect(card).not.toBeNull()
    const cards = card && 'cards' in card ? card.cards : []
    expect(cards.length).toBeGreaterThanOrEqual(3)
    expect(cards.length).toBeLessThanOrEqual(4)
    expect(cards.some((item) => item.role === 'ask')).toBe(true)
    expect(cards.some((item) => item.role === 'know')).toBe(true)
    expect(cards.every((item) => item.source.length > 0)).toBe(true)
  })

  it('keeps the live next step bound to coachNextFrom', () => {
    const next = sidecar.slice(sidecar.indexOf('data-coach-next'), sidecar.indexOf('coach-edge-foot'))
    expect(next).not.toContain('A shorter next step lands after this one.')
    expect(sidecar).toContain('coachNextFrom(')
    expect(next).toContain('cards')
  })
})

const OPUS_ROWS = [
  'claude-3-opus:latest',
  'claude-opus:latest',
  'opus:latest',
  'claude_opus_latest',
  'opus_latest',
  'claude-opus@20250901',
  'claude-3-opus:20240229',
  'CLAUDE-OPUS:LATEST',
  'OPUS:LATEST'
]

describe('L10-1 tagged and underscore Opus ids', () => {
  it.each(OPUS_ROWS)('refuses %s', (id) => {
    expect(holdTierClass('dust', 'base', 'agent_a', id)).not.toMatch(/opus/i)
    expect(holdTierClass('dust', 'think', id, id)).not.toMatch(/opus/i)
  })

  it('keeps purpose and sales-opus-agent', () => {
    expect(holdTierClass('dust', 'base', 'purpose', 'purpose')).toBe('purpose')
    expect(holdTierClass('dust', 'base', 'sales-opus-agent', 'sales-opus-agent')).toBe('sales-opus-agent')
  })
})

describe('the seat uses its own processor', () => {
  const settings = (over: Record<string, unknown> = {}): AskPlanInput['settings'] =>
    ({
      thinkingMode: 'auto',
      cliConnected: { 'claude-cli': true },
      routingMode: 'auto',
      localLlm: { enabled: false, fallback: false, useFor: {} },
      provider: 'openai',
      extraHardThinking: false,
      providerModels: { openai: 'gpt-4.1-mini' },
      ...over
    }) as unknown as AskPlanInput['settings']

  it('an OpenAI seat stays on its company model when the CLI is also connected', () => {
    const plan = planAsk({
      req: { id: 'seat', mode: 'answer', prompt: 'What time is the standup?', history: [] } as AskPlanInput['req'],
      settings: settings(),
      allowed: null,
      orgAllowed: null,
      policy: null
    })
    expect(plan.surfaceProvider).toBe('openai')
    expect(plan.lockedModel).toBe('gpt-4.1-mini')
  })

  it('a locked Haiku stays Haiku unless Extra hard thinking allows Sonnet', () => {
    const haiku = 'claude-haiku-4-5-20251001'
    const sonnet = 'claude-sonnet-4-6'
    expect(holdTierClass('anthropic', 'base', haiku, sonnet)).toBe(haiku)
    expect(holdTierClass('anthropic', 'base', haiku, sonnet, false, true)).toBe(sonnet)
  })

  it('a worker-enforced seat does not fall through to the catalog Sonnet', () => {
    expect(holdTierClass('anthropic', 'think', '', '', true)).toBe('')
  })

  it('an opus company model is not locked', () => {
    const plan = planAsk({
      req: { id: 'opus', mode: 'answer', prompt: 'What time is the standup?', history: [] } as AskPlanInput['req'],
      settings: settings({
        provider: 'anthropic',
        cliConnected: {},
        providerModels: { anthropic: 'claude-opus-4-8' }
      }),
      allowed: null,
      orgAllowed: null,
      policy: null
    })
    expect(plan.lockedModel ?? '').not.toMatch(/opus/i)
  })
})
