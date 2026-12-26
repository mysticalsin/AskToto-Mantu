import { describe, expect, it } from 'vitest'
import { routeTier } from '@shared/routing'
import { winsAsk } from './spotlight-wins'

describe('winsAsk', () => {
  const ask = winsAsk('wins-1', 'agent_ref', 'a long renewal negotiation with a regulated retail bank')

  it('is a fixed lookup that routes base in auto mode', () => {
    expect(ask).toHaveProperty('routeOn', '')
    expect(routeTier(ask, 'auto')).toBe('base')
  })

  it('keeps the pinned agent, the topic and its own id', () => {
    expect(ask).toMatchObject({ id: 'wins-1', agentOverride: 'agent_ref', providerOverride: 'dust', history: [] })
    expect(ask.prompt).toContain('a long renewal negotiation with a regulated retail bank')
  })
})
