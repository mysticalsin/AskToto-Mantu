/**
 * Sentinel H-1, L-1, and L-2. A saved Anthropic key must not skip the processor the user selected.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cliFailureKind } from '@shared/interactive-surface-model'
import { holdTierClass } from '@shared/providers'

const gates = vi.hoisted(() => ({
  primary: vi.fn(() => false),
  vision: vi.fn(() => false)
}))

vi.mock('./llm/local-routing', () => ({
  localPrimaryEligibleFor: gates.primary,
  localFallbackEligibleFor: () => false,
  localAnswerFloorEligibleFor: () => false,
  localVisionPrivacyRequired: gates.vision
}))
vi.mock('./on-device-intent', () => ({ onDeviceAskRefusal: () => null }))

import { ASK_ROUTE_PRECEDENCE, planAsk, type AskPlanInput } from './ask-route'
import { setKeyPresence } from './key-presence'

const settings = (over: Record<string, unknown> = {}): AskPlanInput['settings'] =>
  ({
    thinkingMode: 'never',
    cliConnected: { 'claude-cli': true },
    routingMode: 'auto',
    localLlm: { enabled: true, fallback: false, useFor: { vision: true }, modelId: 'local-test' },
    provider: 'cloudflare',
    extraHardThinking: false,
    ...over
  }) as unknown as AskPlanInput['settings']

function plan(over: Partial<AskPlanInput> = {}) {
  return planAsk({
    req: {
      id: 'h1',
      mode: 'suggest',
      prompt: 'What should I ask next?',
      history: [],
      ...(over.req ?? {})
    } as AskPlanInput['req'],
    settings: over.settings ?? settings(),
    allowed: over.allowed === undefined ? null : over.allowed,
    orgAllowed: over.orgAllowed === undefined ? null : over.orgAllowed,
    policy: null
  })
}

function staysOffCloud(result: { surfaceProvider: string | null; lockedModel: string | null }): void {
  expect(result.surfaceProvider == null || result.surfaceProvider === 'local').toBe(true)
  expect(result.lockedModel ?? '').not.toMatch(/claude-|deepseek|gpt-|@cf\//i)
}

describe('H-1 selected processor before the Anthropic key', () => {
  beforeEach(() => {
    gates.primary.mockReset()
    gates.primary.mockReturnValue(false)
    gates.vision.mockReset()
    gates.vision.mockReturnValue(false)
    setKeyPresence((id) => id === 'anthropic')
  })

  it('Local-first does not send the ask to Anthropic or the company provider', () => {
    gates.primary.mockReturnValue(true)
    const result = plan()
    staysOffCloud(result)
    expect(result.localPrimaryEligible).toBe(true)
    expect(result.unavailable).toBeNull()
  })

  it('the screenshot on-device setting does not send the picture to Anthropic or the company provider', () => {
    gates.vision.mockReturnValue(true)
    const result = plan({
      req: { id: 'h1', mode: 'vision', prompt: 'Read this screenshot', history: [] } as AskPlanInput['req']
    })
    staysOffCloud(result)
    expect(result.unavailable).toMatch(/Nothing was sent/)
  })

  it('an explicit provider override does not send the ask to Anthropic or the company provider', () => {
    const result = plan({
      req: {
        id: 'h1',
        mode: 'answer',
        prompt: 'Use the pinned agent',
        history: [],
        providerOverride: 'dust'
      } as AskPlanInput['req']
    })
    staysOffCloud(result)
  })

  it('org policy does not send the ask to Anthropic or the company provider', () => {
    const result = plan({ allowed: ['local'], orgAllowed: ['local'] })
    staysOffCloud(result)
    expect(result.unavailable).toMatch(/Nothing was sent/)
  })
})

describe('org policy replaces a locked cloud model only after the processor is chosen', () => {
  it('documents precedence with the org pin last', () => {
    expect(ASK_ROUTE_PRECEDENCE).toEqual([
      'screenshot-on-device',
      'local-first',
      'provider-override',
      'selected-processor-chain',
      'org-model-pin'
    ])
  })
})

describe('L-1 and L-2', () => {
  it('a bare 401 is not a CLI failure, and a status line is', () => {
    expect(cliFailureKind('see code 401 in the note')).toBeNull()
    expect(cliFailureKind('401 Unauthorized')).toBe('exit')
    expect(cliFailureKind('500 Internal Server Error')).toBe('exit')
    expect(cliFailureKind('429 Too Many Requests')).toBe('rate-limit')
  })

  it('a Dust agent id that merely contains opus is kept', () => {
    expect(holdTierClass('dust', 'base', 'sales-opus-agent', 'sales-opus-agent')).toBe('sales-opus-agent')
  })
})
