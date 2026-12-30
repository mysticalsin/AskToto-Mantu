import { beforeEach, describe, expect, it } from 'vitest'
import type { HistoryResult, ListResult } from '@shared/conversations'
import { noteAskAttachments, resetAskAttachments } from './ask-attachments'
import { asksFromConversationService, type AskHistoryReader } from './ask-source'

const id = `c_${'ab'.repeat(16)}`
const older = `c_${'cd'.repeat(16)}`
const turn = `t_${'ef'.repeat(16)}`

function listed(rows: { id: string; updatedAt: number; turnCount: number }[]): ListResult {
  return {
    ok: true,
    conversations: rows.map((row) => ({
      ...row,
      assistantId: 'sys-ask',
      status: 'live' as const,
      deadReason: null,
      linkedFrom: null,
      supersededBy: null
    }))
  }
}

function page(turns: { seq: number; text: string }[], nextBefore: string | null): HistoryResult {
  return {
    ok: true,
    turns: turns.map((item) => ({ id: turn, seq: item.seq, role: 'user' as const, text: item.text, at: 1 })),
    nextBefore,
    latestSeq: turns.at(-1)?.seq ?? 0,
    anchor: null,
    status: 'live',
    deadReason: null
  }
}

describe('asks from the conversation service', () => {
  beforeEach(() => resetAskAttachments())

  it('pages until the cursor ends and sorts turns', async () => {
    const service: AskHistoryReader = {
      list: async () => listed([{ id, updatedAt: 9, turnCount: 3 }]),
      history: async (input) =>
        input.before === 's2'
          ? page([{ seq: 1, text: 'first' }], null)
          : page(
              [
                { seq: 3, text: 'third' },
                { seq: 2, text: 'second' }
              ],
              's2'
            )
    }
    const loaded = await asksFromConversationService(service)({ fingerprint: '', pending: false })
    expect(loaded?.asks[0]?.turns.map((item) => item.text)).toEqual(['first', 'second', 'third'])
    expect(loaded?.skipped).toBe(false)
  })

  it('returns nothing for a conversation whose page cursor repeats', async () => {
    const service: AskHistoryReader = {
      list: async () => listed([{ id, updatedAt: 9, turnCount: 1 }]),
      history: async () => page([{ seq: 2, text: 'stuck' }], 's2')
    }
    const loaded = await asksFromConversationService(service)({ fingerprint: '', pending: false })
    expect(loaded?.asks).toEqual([])
    expect(loaded?.fingerprint).toBe('')
  })

  it('does not keep a partial page when a later page fails', async () => {
    const service: AskHistoryReader = {
      list: async () => listed([{ id, updatedAt: 9, turnCount: 2 }]),
      history: async (input) =>
        input.before ? { ok: false, reason: 'unavailable' } : page([{ seq: 2, text: 'new' }], 's2')
    }
    const loaded = await asksFromConversationService(service)({ fingerprint: '', pending: false })
    expect(loaded?.asks).toEqual([])
  })

  it('returns null when the list is signed out, and skips a repeat of the same list', async () => {
    const signedOut: AskHistoryReader = {
      list: async () => ({ ok: false, reason: 'signed-out' }),
      history: async () => page([], null)
    }
    expect(await asksFromConversationService(signedOut)({ fingerprint: '', pending: false })).toBeNull()
    const service: AskHistoryReader = {
      list: async () => listed([{ id, updatedAt: 9, turnCount: 0 }]),
      history: async () => page([], null)
    }
    const first = await asksFromConversationService(service)({ fingerprint: '', pending: false })
    const second = await asksFromConversationService(service)({ fingerprint: first!.fingerprint, pending: false })
    expect(second).toMatchObject({ skipped: true, asks: [] })
  })

  it('puts dock names on the single newest ask', async () => {
    noteAskAttachments('dock', [{ name: 'C:\\Users\\x\\a.txt', bytes: 4 }])
    const service: AskHistoryReader = {
      list: async () =>
        listed([
          { id: older, updatedAt: 1, turnCount: 1 },
          { id, updatedAt: 5, turnCount: 1 }
        ]),
      history: async () => page([], null)
    }
    const loaded = await asksFromConversationService(service)({ fingerprint: '', pending: true })
    const newest = loaded?.asks.find((item) => item.id === id)
    const rest = loaded?.asks.find((item) => item.id === older)
    expect(newest?.attachments).toEqual([{ name: 'a.txt', bytes: 4 }])
    expect(rest?.attachments).toEqual([])
  })

  it('does not guess which ask gets dock names when two are equally new', async () => {
    noteAskAttachments('dock', [{ name: 'a.txt', bytes: 1 }])
    const service: AskHistoryReader = {
      list: async () =>
        listed([
          { id, updatedAt: 5, turnCount: 1 },
          { id: older, updatedAt: 5, turnCount: 1 }
        ]),
      history: async () => page([], null)
    }
    const loaded = await asksFromConversationService(service)({ fingerprint: '', pending: true })
    expect(loaded?.asks.every((item) => item.attachments.length === 0)).toBe(true)
  })

  it('does not copy a conversation without a turn, and gives it no waiting name', async () => {
    noteAskAttachments('dock', [{ name: 'a.txt', bytes: 1 }])
    const service: AskHistoryReader = {
      list: async () =>
        listed([
          { id: older, updatedAt: 1, turnCount: 1 },
          { id, updatedAt: 5, turnCount: 0 }
        ]),
      history: async () => page([{ seq: 1, text: 'asked' }], null)
    }
    const loaded = await asksFromConversationService(service)({ fingerprint: '', pending: true })
    expect(loaded?.asks.map((ask) => [ask.id, ask.attachments.length])).toEqual([[older, 1]])
  })
})
