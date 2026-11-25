import { describe, expect, it } from 'vitest'
import { harness, turn } from './__fixtures__/conversation-harness'

const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r)}`)
  return r as Extract<T, { ok: true }>
}

function withMeeting() {
  const h = harness()
  h.assistants.push({ id: 'sys-meeting', archived: false, name: 'Meeting' })
  return h
}

describe('an empty or aborted listen leaves no meeting thread behind (R7-P2-06)', () => {
  it('start and stop with no lines: the thread list is unchanged', async () => {
    const h = withMeeting()
    const service = h.newService()
    const before = ok(await service.list()).conversations
    const opened = ok(await service.open({ assistantId: 'sys-meeting' }))
    expect(opened.conversation.turnCount).toBe(0)
    expect(ok(await service.list()).conversations).toEqual(before)
  })

  it('repeated empty listens do not accumulate shells or use up the thread limit', async () => {
    const h = withMeeting()
    const service = h.newService()
    for (let i = 0; i < 5; i += 1) ok(await service.open({ assistantId: 'sys-meeting', fresh: true }))
    expect(ok(await service.list()).conversations).toEqual([])
    const stored = await h.store().index.transact(
      (doc) => ({ commit: false, value: doc.conversations.length }),
      h.current.scope!
    )
    expect(stored).toMatchObject({ ok: true, value: 1 })
  })

  it('a meeting thread that took its first turn is listed and kept', async () => {
    const h = withMeeting()
    const service = h.newService()
    const opened = ok(await service.open({ assistantId: 'sys-meeting' }))
    ok(
      await service.append({
        conversationId: opened.conversation.id,
        assistantId: 'sys-meeting',
        runId: 'r1',
        turns: [turn('user', 'q')]
      })
    )
    ok(await service.open({ assistantId: 'sys-meeting', fresh: true }))
    const listed = ok(await service.list()).conversations
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ id: opened.conversation.id, turnCount: 1 })
  })

  it('an empty thread for any other assistant is still listed (only the meeting shell is hidden)', async () => {
    const h = withMeeting()
    const service = h.newService()
    ok(await service.open({ assistantId: 'sys-general' }))
    expect(ok(await service.list()).conversations).toHaveLength(1)
  })
})
