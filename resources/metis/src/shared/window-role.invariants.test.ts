import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import { CONVERSATION_IPC } from './conversation/conversation-session'
import { IPC } from './ipc'
import { createActivationDrop, gateMainOnlyApis, windowRoleFromUrl } from './window-role'

const SEED = 20261128
const RUNS = 200

describe('INV-41 window role', () => {
  it('INV-41 a parseable href is onboarding only when exclusiveOnboarding is 1', () => {
    fc.assert(
      fc.property(fc.oneof(fc.constant(undefined), fc.string({ maxLength: 80 })), (href) => {
        if (!href) return windowRoleFromUrl(href) === 'main'
        try {
          const onboarding = new URL(href).searchParams.get('exclusiveOnboarding') === '1'
          return windowRoleFromUrl(href) === (onboarding ? 'onboarding' : 'main')
        } catch {
          const stamped = href.includes('exclusiveOnboarding=1')
          return windowRoleFromUrl(href) === (stamped ? 'onboarding' : 'main')
        }
      }),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('INV-41 a missing or ordinary unparseable href stays main', () => {
    expect(windowRoleFromUrl(undefined)).toBe('main')
    expect(windowRoleFromUrl('')).toBe('main')
    expect(windowRoleFromUrl('not a url')).toBe('main')
  })

  it('INV-41 SUSPECT unparseable exclusive location fails closed to onboarding', () => {
    expect(windowRoleFromUrl('index.html?exclusiveOnboarding=1')).toBe('onboarding')
    expect(windowRoleFromUrl('\nexclusiveOnboarding=1')).toBe('onboarding')
    fc.assert(
      fc.property(fc.string({ maxLength: 24 }), fc.string({ maxLength: 24 }), (left, right) => {
        const href = `\n${left}exclusiveOnboarding=1${right}`
        try {
          new URL(href)
          return true
        } catch {
          return windowRoleFromUrl(href) === 'onboarding'
        }
      }),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('INV-41 bug class: the onboarding page must not send meeting-start', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.stringMatching(/^[a-z]{1,12}$/), { minLength: 1, maxLength: 5 }),
        async (names) => {
          const calls: string[] = []
          const conversations: Record<string, () => Promise<{ ok: boolean }>> = {}
          for (const name of names) {
            conversations[name] = async () => {
              calls.push(name)
              return { ok: true }
            }
          }
          const gated = gateMainOnlyApis('onboarding', {
            conversations,
            getMeetingPhase: async (): Promise<{
              phase: 'idle' | 'capturing'
              startedAt: number | null
              generation: number
              endedBy: null
            }> => ({ phase: 'capturing', startedAt: 1, generation: 2, endedBy: null }),
            transitionMeetingPhase: async () => {
              calls.push('transition')
              return true
            }
          })
          const phase = await gated.getMeetingPhase()
          const started = await gated.transitionMeetingPhase()
          for (const name of names) await gated.conversations[name]()
          return started === false && phase.phase === 'idle' && phase.generation === 0 && calls.length === 0
        }
      ),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('INV-41 onboarding never sends an activation cancel; main sends exactly one', () => {
    const channels = {
      meeting: IPC.meetingStartActivationCancel,
      command: IPC.commandMicActivationCancel,
      conversation: CONVERSATION_IPC.startActivationCancel
    } as const
    type Kind = 'meeting' | 'command' | 'conversation'
    fc.assert(
      fc.property(fc.constantFrom<Kind>('meeting', 'command', 'conversation'), (kind) => {
        const onboarding = vi.fn(async (_channel: string) => true)
        const main = vi.fn(async (_channel: string) => true)
        createActivationDrop({ invoke: onboarding }, 'onboarding')(null, kind)
        createActivationDrop({ invoke: main }, 'main')(null, kind)
        return onboarding.mock.calls.length === 0 && main.mock.calls[0]?.[0] === channels[kind]
      }),
      { seed: SEED, numRuns: RUNS }
    )
  })
})
