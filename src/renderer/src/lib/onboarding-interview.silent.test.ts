import { beforeEach, describe, expect, it } from 'vitest'
import {
  draftsFromAnswers,
  type InterviewConfirmResult,
  type InterviewDraft,
  type InterviewProposeResult
} from '@shared/onboarding-interview'
import { createDefaultAssistants, resetSilentAssistantCreate } from './onboarding-interview'

const answers = {
  role: 'sales' as const,
  meetings: ['client' as const],
  outcome: 'actions' as const,
  tone: 'brief' as const
}
const proposalId = 'ab'.repeat(16)
const previewHash = 'cd'.repeat(32)
const createdId = `a_${'ef'.repeat(16)}`

const proposed = { ok: true as const, proposalId, previewHash, expiresAt: 1, items: [] }
const refused = (reason: 'unavailable' | 'expired' | 'invalid' | 'unknown-proposal'): InterviewProposeResult =>
  ({ ok: false, reason: reason === 'expired' || reason === 'unknown-proposal' ? 'unavailable' : reason })

describe('silent default assistants', () => {
  beforeEach(() => resetSilentAssistantCreate())

  it('proposes the three included defaults and confirms them once', async () => {
    const seen: InterviewDraft[][] = []
    const result = await createDefaultAssistants(answers, {
      save: async () => ({ ok: true }),
      propose: async (drafts) => {
        seen.push(drafts)
        return { ...proposed, items: [{ name: drafts[0]!.name }] } as unknown as InterviewProposeResult
      },
      confirm: async (id: string, hash: string) => {
        expect(id).toBe(proposalId)
        expect(hash).toBe(previewHash)
        return {
          ok: true,
          createdCount: 1,
          view: { status: 'complete', step: 4, answers, drafts: [], createdIds: [createdId] }
        } as InterviewConfirmResult
      }
    })
    expect(result).toEqual([createdId])
    expect(seen).toHaveLength(1)
    expect(seen[0]).toEqual(draftsFromAnswers(answers))
    expect(seen[0]!.every((draft) => draft.include)).toBe(true)
  })

  it('uses the other-role defaults when answers are empty or the role is unknown', async () => {
    const seen: InterviewDraft[][] = []
    const api = {
      propose: async (drafts: InterviewDraft[]) => {
        seen.push(drafts)
        return refused('unavailable')
      },
      confirm: async () => ({ ok: false, reason: 'invalid' }) as InterviewConfirmResult
    }
    expect(await createDefaultAssistants({}, api)).toEqual([])
    expect(await createDefaultAssistants({ role: 'nope' as 'sales' }, api)).toEqual([])
    expect(seen).toHaveLength(2)
    expect(seen[0]).toEqual(draftsFromAnswers({}))
    expect(seen[1]).toEqual(draftsFromAnswers({}))
    expect(seen[0]!.every((draft) => draft.include && !draft.name.includes('\\'))).toBe(true)
  })

  it('retries once when the proposal expired, and stops on any other refusal', async () => {
    let confirms = 0
    const expired = await createDefaultAssistants(answers, {
      propose: async () => ({ ...proposed, items: [{ name: 'Discovery call' }] }) as unknown as InterviewProposeResult,
      confirm: async (id: string, hash: string) => {
        expect(id).toBe(proposalId)
        expect(hash).toBe(previewHash)
        confirms += 1
        if (confirms === 1) return { ok: false, reason: 'expired' } as InterviewConfirmResult
        return {
          ok: true,
          createdCount: 1,
          view: { status: 'complete', step: 4, answers, drafts: [], createdIds: [createdId] }
        } as InterviewConfirmResult
      }
    })
    expect(confirms).toBe(2)
    expect(expired).toEqual([createdId])

    resetSilentAssistantCreate()
    let proposes = 0
    confirms = 0
    const stopped = await createDefaultAssistants(
      { role: 'engineering' },
      {
        propose: async () => {
          proposes += 1
          return { ...proposed, items: [{ name: 'Team sync' }] } as unknown as InterviewProposeResult
        },
        confirm: async (id: string, hash: string) => {
          expect(id).toBe(proposalId)
          expect(hash).toBe(previewHash)
          confirms += 1
          return { ok: false, reason: 'invalid' } as InterviewConfirmResult
        }
      }
    )
    expect(stopped).toEqual([])
    expect(proposes).toBe(1)
    expect(confirms).toBe(1)
  })

  it('returns no ids when the bridge is missing, save throws, or propose throws', async () => {
    expect(await createDefaultAssistants(answers, undefined)).toEqual([])
    expect(await createDefaultAssistants(answers, {})).toEqual([])
    let proposedOnce = false
    expect(
      await createDefaultAssistants(
        { role: 'leadership' },
        {
          save: async () => {
            throw new Error('disk')
          },
          propose: async () => {
            proposedOnce = true
            throw new Error('ipc')
          },
          confirm: async () => {
            throw new Error('confirm')
          }
        }
      )
    ).toEqual([])
    expect(proposedOnce).toBe(true)
  })

  it('returns no ids when propose never settles', async () => {
    const result = await createDefaultAssistants(
      { role: 'consulting' },
      {
        propose: () => new Promise(() => {}),
        confirm: async () => ({ ok: false, reason: 'invalid' }) as InterviewConfirmResult
      },
      { timeoutMs: 25 }
    )
    expect(result).toEqual([])
  })

  it('shares one in-flight create for the same answers', async () => {
    let calls = 0
    const api = {
      propose: async () => {
        calls += 1
        await new Promise((resolve) => setTimeout(resolve, 30))
        return refused('unavailable')
      },
      confirm: async () => ({ ok: false, reason: 'invalid' }) as InterviewConfirmResult
    }
    const [a, b] = await Promise.all([
      createDefaultAssistants({ role: 'other', roleOther: 'Ops' }, api),
      createDefaultAssistants({ role: 'other', roleOther: 'Ops' }, api)
    ])
    expect(a).toEqual([])
    expect(b).toEqual([])
    expect(calls).toBe(1)
  })
})
