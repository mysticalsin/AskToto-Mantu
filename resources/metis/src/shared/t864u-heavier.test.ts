/**
 * t864u (Nov 20, 23:34 BRT). A CLI seat uses Haiku for a regular ask and Sonnet for a heavier one.
 * Extra hard thinking forces Sonnet. Opus is never selected.
 */
import { describe, expect, it } from 'vitest'
import { CLI_HAIKU, CLI_SONNET, interactiveSurfaceModel } from './interactive-surface-model'

const seat = { cliConnected: true as const }

describe('t864u heavier tasks use Sonnet and never Opus', () => {
  it('a regular ask stays on Haiku', () => {
    expect(interactiveSurfaceModel({ ...seat, prompt: 'What time is it?' })).toMatchObject({
      model: CLI_HAIKU,
      tier: 'regular'
    })
  })

  it('a think tier uses Sonnet', () => {
    const route = interactiveSurfaceModel({ ...seat, tier: 'think', prompt: 'ok' })
    expect(route).toMatchObject({ model: CLI_SONNET, tier: 'heavier' })
    if (route.ok) expect(route.model.toLowerCase()).not.toContain('opus')
  })

  it('a deep tier uses Sonnet', () => {
    const route = interactiveSurfaceModel({ ...seat, tier: 'deep', prompt: 'ok' })
    expect(route).toMatchObject({ model: CLI_SONNET, tier: 'heavier' })
    if (route.ok) expect(route.model.toLowerCase()).not.toContain('opus')
  })

  it('a summary uses Sonnet', () => {
    const route = interactiveSurfaceModel({ ...seat, mode: 'summary', prompt: 'ok' })
    expect(route).toMatchObject({ model: CLI_SONNET, tier: 'heavier' })
    if (route.ok) expect(route.model.toLowerCase()).not.toContain('opus')
  })

  it('a proposal uses Sonnet', () => {
    const route = interactiveSurfaceModel({ ...seat, prompt: 'Draft the proposal for the bid.' })
    expect(route).toMatchObject({ model: CLI_SONNET, tier: 'heavier' })
    if (route.ok) expect(route.model.toLowerCase()).not.toContain('opus')
  })

  it('a hard question uses Sonnet', () => {
    const route = interactiveSurfaceModel({ ...seat, prompt: 'Explain the architecture trade-offs.' })
    expect(route).toMatchObject({ model: CLI_SONNET, tier: 'heavier' })
    if (route.ok) expect(route.model.toLowerCase()).not.toContain('opus')
  })

  it('Extra hard thinking forces Sonnet for a regular ask', () => {
    const route = interactiveSurfaceModel({ ...seat, extraHardThinking: true, prompt: 'hi' })
    expect(route).toMatchObject({ model: CLI_SONNET, tier: 'heavier' })
    if (route.ok) expect(route.model.toLowerCase()).not.toContain('opus')
  })
})
