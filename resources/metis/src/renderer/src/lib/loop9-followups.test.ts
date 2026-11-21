/**
 * Loop 9. Opus catalog ids, the ask handler's processor order, the model label, and the current-meeting line.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { holdTierClass } from '@shared/providers'
import { coachNextFrom } from '../features/live-coach/coach-next'
import { cloudCoachModel } from '../features/live-coach/LiveCoachSettings'
import type { PublicSettings } from '@shared/ipc'

const settingsSrc = readFileSync(join(__dirname, '../features/live-coach/LiveCoachSettings.tsx'), 'utf8')
const appSrc = readFileSync(join(__dirname, '../App.tsx'), 'utf8')
const indexSrc = readFileSync(join(__dirname, '../../../main/index.ts'), 'utf8')

const OPUS_IDS = [
  'claude-3-opus-20240229',
  'anthropic/claude-opus-4-8',
  'us.anthropic.claude-opus-4-8-v1:0',
  'eu.anthropic.claude-opus-4-5',
  'claude-opus-4-8@20250901'
]

describe('L-1 Opus catalog ids are refused', () => {
  it('refuses dated, prefixed, Bedrock, and Vertex Opus ids', () => {
    for (const id of OPUS_IDS) {
      expect(holdTierClass('dust', 'base', 'agent_a', id), id).not.toMatch(/opus/i)
      expect(holdTierClass('dust', 'think', id, id), id).not.toMatch(/opus/i)
    }
  })

  it('keeps a Dust agent id that merely contains opus', () => {
    expect(holdTierClass('dust', 'base', 'sales-opus-agent', 'sales-opus-agent')).toBe('sales-opus-agent')
    expect(holdTierClass('dust', 'base', 'purpose', 'purpose')).toBe('purpose')
  })
})

describe('I-2 processor order in the ask handler', () => {
  it('applies Local-first, the screenshot setting, and an override before the cloud chain', () => {
    const planAt = indexSrc.indexOf('const route = planAsk(')
    const pickedAt = indexSrc.indexOf('pickPrimaryProvider(req.providerOverride, localPrimaryEligible', planAt)
    const chainAt = indexSrc.indexOf('const chainOk =', pickedAt)
    const primaryAt = indexSrc.indexOf('const primary = chainOk', chainAt)
    expect(planAt).toBeGreaterThan(-1)
    expect(pickedAt).toBeGreaterThan(planAt)
    expect(chainAt).toBeGreaterThan(pickedAt)
    expect(primaryAt).toBeGreaterThan(chainAt)
    const gate = indexSrc.slice(pickedAt, primaryAt)
    expect(gate).toMatch(/localVisionRequired/)
    expect(gate).toMatch(/!localVisionRequired/)
    expect(gate).toMatch(/!localPrimaryEligible/)
    expect(gate).toMatch(/!req\.providerOverride/)
    expect(indexSrc.slice(primaryAt, primaryAt + 160)).toContain('surfaceProvider')
  })
})

describe('I-3 model label matches the seat', () => {
  it('does not prefix Anthropic onto another provider', () => {
    expect(settingsSrc).not.toContain('Anthropic · {cloudCoachModel')
    const line = cloudCoachModel({
      extraHardThinking: false,
      provider: 'openai',
      cliConnected: {}
    } as PublicSettings)
    expect(line.startsWith('Anthropic')).toBe(false)
    expect(line).toContain('gpt-4o-mini')
  })
})

describe('I-4 the current meeting is not called a past meeting', () => {
  it('labels the live line as this meeting', () => {
    const coach = appSrc.slice(appSrc.indexOf('if (coachSurface)'), appSrc.indexOf('const body:', appSrc.indexOf('if (coachSurface)')))
    expect(coach).not.toMatch(/prior=\{listen\.lines/)
    expect(coach).not.toMatch(/priorMeeting=\{listen\.lines/)
    const card = coachNextFrom({ mode: 'sales', current: 'We need a shorter pilot.' })
    expect(card && 'text' in card ? card.text : '').toMatch(/this meeting/i)
    expect(card && 'text' in card ? card.text : '').not.toMatch(/past meeting/i)
  })
})
