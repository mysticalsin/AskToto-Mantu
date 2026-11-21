import { describe, expect, it } from 'vitest'
import {
  API_HAIKU,
  API_SONNET,
  CLI_HAIKU,
  CLI_SONNET,
  type CliFailure,
  type InteractiveRouteInput,
  cliFailureKind,
  interactiveSurfaceModel
} from './interactive-surface-model'

const FLASH = '@cf/deepseek-ai/deepseek-v4-flash-0731'
const PRO = '@cf/deepseek-ai/deepseek-v4-pro-0813'
const company = { companyProvider: 'cloudflare', companyModels: { regular: FLASH, heavier: PRO } }

function route(over: InteractiveRouteInput = {}) {
  return interactiveSurfaceModel(over)
}

describe('interactive route table', () => {
  it('a Claude CLI seat uses Haiku for a regular task and Sonnet for a heavier one', () => {
    expect(route({ cliConnected: true, prompt: 'What time is it?' })).toMatchObject({
      ok: true,
      route: 'cli',
      provider: 'claude-cli',
      model: CLI_HAIKU,
      tier: 'regular'
    })
    expect(route({ cliConnected: true, tier: 'think' })).toMatchObject({ model: CLI_SONNET, tier: 'heavier' })
    expect(route({ cliConnected: true, tier: 'deep' })).toMatchObject({ model: CLI_SONNET, tier: 'heavier' })
    expect(route({ cliConnected: true, mode: 'summary', prompt: 'ok' })).toMatchObject({
      model: CLI_SONNET,
      tier: 'heavier'
    })
    expect(route({ cliConnected: true, prompt: 'Draft the proposal for the bid.' })).toMatchObject({
      model: CLI_SONNET,
      tier: 'heavier'
    })
    expect(route({ cliConnected: true, extraHardThinking: true, prompt: 'hi' })).toMatchObject({
      model: CLI_SONNET,
      tier: 'heavier'
    })
  })

  it.each([
    'missing',
    'logged-out',
    'exit',
    'timeout',
    'rate-limit'
  ] as CliFailure[])('CLI failure %s keeps the tier and moves to the API', (cliFailure) => {
    expect(route({ cliConnected: true, cliFailure, hasAnthropicKey: true, prompt: 'hi' })).toMatchObject({
      route: 'anthropic',
      provider: 'anthropic',
      model: API_HAIKU,
      tier: 'regular'
    })
    expect(route({ cliConnected: true, cliFailure, hasAnthropicKey: true, tier: 'deep' })).toMatchObject({
      model: API_SONNET,
      tier: 'heavier'
    })
    expect(route({ cliConnected: true, cliFailure, hasAnthropicKey: true, extraHardThinking: true })).toMatchObject({
      model: API_SONNET,
      tier: 'heavier'
    })
    expect(route({ cliConnected: true, cliFailure, ...company, prompt: 'hi' })).toMatchObject({
      route: 'company',
      provider: 'cloudflare',
      model: FLASH
    })
  })

  it('no CLI uses the company provider, including default Cloudflare', () => {
    expect(route({ ...company, prompt: 'What time is it?' })).toMatchObject({
      route: 'company',
      provider: 'cloudflare',
      model: FLASH,
      tier: 'regular'
    })
    expect(route({ ...company, tier: 'think' })).toMatchObject({ model: PRO, tier: 'heavier' })
    expect(route({ ...company, extraHardThinking: true })).toMatchObject({ model: PRO, tier: 'heavier' })
  })

  it('sends nothing when no CLI, no key, and no company provider exist', () => {
    const none = route({ prompt: 'hello' })
    expect(none.ok).toBe(false)
    if (!none.ok) expect(none.error).toMatch(/Nothing was sent/)
  })

  it('never reaches Opus', () => {
    const failures: Array<CliFailure | null> = [null, 'missing', 'logged-out', 'exit', 'timeout', 'rate-limit']
    for (const cliConnected of [false, true]) {
      for (const cliFailure of failures) {
        for (const extraHardThinking of [false, true]) {
          for (const tier of ['base', 'think', 'deep'] as const) {
            const result = route({
              cliConnected,
              cliFailure: cliConnected ? cliFailure : null,
              extraHardThinking,
              tier,
              hasAnthropicKey: true,
              ...company,
              prompt: 'write a function and compare the proposal'
            })
            expect(result.ok).toBe(true)
            if (result.ok) expect(result.model.toLowerCase()).not.toContain('opus')
          }
        }
      }
    }
  })

  it('classifies CLI failures without reading the answer', () => {
    expect(cliFailureKind('Claude AI usage limit reached')).toBe('rate-limit')
    expect(cliFailureKind('timed out')).toBe('timeout')
    expect(cliFailureKind('not logged in')).toBe('logged-out')
    expect(cliFailureKind('spawn ENOENT')).toBe('missing')
    expect(cliFailureKind('exit status 1')).toBe('exit')
    expect(cliFailureKind('network blip')).toBeNull()
    expect(cliFailureKind('400 Bad Request')).toBeNull()
    expect(cliFailureKind('401 Unauthorized')).toBe('exit')
    expect(cliFailureKind('429 Too Many Requests')).toBe('rate-limit')
    expect(cliFailureKind('500 Internal Server Error')).toBe('exit')
    expect(cliFailureKind('1401 extra')).toBeNull()
  })

  it('does not skip cases', () => {
    const src = require('node:fs').readFileSync(__filename, 'utf8') as string
    expect(src).not.toMatch(/\b(it|test|describe)\.skip\b|\bxit\b|\bxfail\b/)
  })
})
