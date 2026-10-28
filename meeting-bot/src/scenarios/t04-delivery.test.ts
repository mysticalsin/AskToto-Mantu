// T-04: delivery. One vault package per enrolled recipient, email only to enrolled addresses, nothing for others.
import { describe, expect, it } from 'vitest'
import { channelsFor } from '../../../operator/src/meeting-delivery'
import { summarize } from './pipeline-kit'
import { buildWorld, scriptConversation } from './scenario-kit'

describe('T-04 delivery', () => {
  // There is ONE delivery builder: the Operator's (operator/src/meeting-delivery.ts). The bot only posts the summary.
  // Recipients (enrolled claims only), per-person action items, the private-context exclusion and the email/vault
  // channels are proven end to end through the real routes in t04-delivery-routes.test.ts. Here: the channel rule.
  it('routes each preference through the Operator rule, with a vault fallback for email without an address', () => {
    expect(channelsFor('vault', false)).toEqual({ channels: ['vault'], fallback: false })
    expect(channelsFor('email', true)).toEqual({ channels: ['email'], fallback: false })
    expect(channelsFor('both', true)).toEqual({ channels: ['vault', 'email'], fallback: false })
    expect(channelsFor('none', true)).toEqual({ channels: [], fallback: false })
    expect(channelsFor('email', false)).toEqual({ channels: ['vault'], fallback: true })
    expect(channelsFor('both', false)).toEqual({ channels: ['vault'], fallback: true })
  })

  it('delivers nothing for a meeting that was objected to', async () => {
    const w = buildWorld()
    scriptConversation(w)
    w.provider.chat(14_000, 'p-ben', 'stop recording')
    await w.clock.advance(30_000)
    await w.outcome
    const r = await summarize(w)
    expect(r.segments).toEqual([])
  })
})
