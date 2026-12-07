import { describe, expect, it, vi } from 'vitest'
import { IPC, type AskStart } from '@shared/ipc'
import { answerInstantly, type InstantAskDeps } from './instant-answer-ask'

const request = (extra: Partial<AskStart> = {}): AskStart =>
  ({
    id: 'ask-1',
    mode: 'answer',
    prompt: 'What is 5 times 32?',
    inputOrigin: 'user-typed',
    history: [],
    ...extra
  }) as AskStart

const SETTINGS = { provider: 'claude-cli', askFollowUpMemory: false } as const

const setup = (clock: number[] = [100, 103]) => {
  const sent: Array<{ channel: string; payload: unknown }> = []
  const turn = {
    send: (channel: string, payload: unknown): boolean => {
      sent.push({ channel, payload })
      return true
    }
  }
  const audit = vi.fn()
  const firstVisible = vi.fn()
  const ticks = [...clock]
  const deps: InstantAskDeps = { audit, firstVisible, now: () => ticks.shift() ?? 0 }
  return { sent, turn, audit, firstVisible, deps }
}

describe('answerInstantly: the ask handler seam for exact arithmetic', () => {
  it('a hit publishes meta, delta, done in that order through the ask turn', () => {
    const { sent, turn, deps } = setup()
    expect(answerInstantly(request(), turn, SETTINGS, deps)).toBe(true)
    expect(sent).toEqual([
      { channel: IPC.streamMeta, payload: { id: 'ask-1', provider: 'claude-cli', tier: 'base', instant: true } },
      { channel: IPC.streamDelta, payload: { id: 'ask-1', text: '160' } },
      { channel: IPC.streamDone, payload: { id: 'ask-1' } }
    ])
  })

  it('marks the first visible text and writes one ask.instant audit line with a duration and no prompt', () => {
    const { turn, audit, firstVisible, deps } = setup([100, 103])
    answerInstantly(request(), turn, SETTINGS, deps)
    expect(firstVisible).toHaveBeenCalledWith('ask-1')
    expect(audit).toHaveBeenCalledTimes(1)
    expect(audit).toHaveBeenCalledWith('ask.instant', { ms: 3 })
    expect(JSON.stringify(audit.mock.calls)).not.toContain('times')
  })

  it('a miss sends nothing and reports false so the provider path runs as before', () => {
    const { sent, turn, audit, firstVisible, deps } = setup()
    expect(answerInstantly(request({ prompt: 'who is 5 times champion' }), turn, SETTINGS, deps)).toBe(false)
    expect(sent).toEqual([])
    expect(audit).not.toHaveBeenCalled()
    expect(firstVisible).not.toHaveBeenCalled()
  })

  it('is skipped when Dust answers and follow-up memory is on, since the Dust conversation would miss the turn', () => {
    const { sent, turn, deps } = setup()
    const dustWithMemory = { provider: 'dust', askFollowUpMemory: true } as const
    expect(answerInstantly(request(), turn, dustWithMemory, deps)).toBe(false)
    expect(sent).toEqual([])
  })

  it('still answers when Dust is active but follow-up memory is off, and when memory is on for another provider', () => {
    const dustNoMemory = { provider: 'dust', askFollowUpMemory: false } as const
    const cliWithMemory = { provider: 'claude-cli', askFollowUpMemory: true } as const
    expect(answerInstantly(request(), setup().turn, dustNoMemory, setup().deps)).toBe(true)
    expect(answerInstantly(request(), setup().turn, cliWithMemory, setup().deps)).toBe(true)
  })

  it.each<[string, Partial<AskStart>]>([
    ['a deeper ask', { depth: 'deeper' }],
    ['an ask with an attachment', { attachmentIds: ['11111111-1111-4111-8111-111111111111'] }],
    ['an ask with a screenshot', { image: 'AAAA' }],
    ['an ask that wants screen context', { wantsScreenContext: true }],
    ['a vision ask', { mode: 'vision' }],
    ['a spoken ask', { inputOrigin: 'user-spoken-by-owner' }],
    ['an ask pinned to an agent', { agentOverride: 'agent-1' }],
    ['an ask forced to a provider', { providerOverride: 'dust' }],
    ['a fact-check ask', { kind: 'factcheck' }]
  ])('%s is left to the model', (_label, extra) => {
    const { sent, turn, deps } = setup()
    expect(answerInstantly(request(extra), turn, SETTINGS, deps)).toBe(false)
    expect(sent).toEqual([])
  })
})
