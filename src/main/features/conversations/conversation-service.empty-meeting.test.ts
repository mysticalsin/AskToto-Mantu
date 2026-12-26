import { describe, expect, it } from 'vitest'
import { CONVERSATION_LIMIT_PER_OWNER } from '@shared/conversations'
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

  it('opening another assistant keeps the meeting thread, which still accepts its first answer (U4b3 B2)', async () => {
    const h = withMeeting()
    const service = h.newService()
    const meeting = ok(await service.open({ assistantId: 'sys-meeting' }))
    ok(await service.open({ assistantId: 'sys-general' }))
    const appended = await service.append({
      conversationId: meeting.conversation.id,
      assistantId: 'sys-meeting',
      runId: 'late',
      turns: [turn('user', 'q'), turn('assistant', 'a')]
    })
    expect(ok(appended).conversationId).toBe(meeting.conversation.id)
    const listed = ok(await service.list()).conversations
    expect(listed.map((c) => c.id)).toContain(meeting.conversation.id)
  })

  it('a meeting thread holding a draft is not empty: listed, and kept with its draft (U4b3 B2)', async () => {
    const h = withMeeting()
    const service = h.newService()
    const meeting = ok(await service.open({ assistantId: 'sys-meeting' }))
    ok(await service.draftSet({ conversationId: meeting.conversation.id, text: 'half typed' }))
    expect(ok(await service.list()).conversations.map((c) => c.id)).toEqual([meeting.conversation.id])
    ok(await service.open({ assistantId: 'sys-meeting', fresh: true }))
    const draft = ok(await service.draftGet({ conversationId: meeting.conversation.id }))
    expect(draft.text).toBe('half typed')
  })

  it('hidden meeting shells do not count toward the cap when a dead thread is linked (U4b3)', async () => {
    const h = withMeeting()
    h.assistants.push({ id: 'sys-sales', archived: false, name: 'Sales' })
    const service = h.newService()
    const first = ok(await service.open({ assistantId: 'sys-general' }))
    ok(
      await service.append({
        conversationId: first.conversation.id,
        assistantId: 'sys-general',
        runId: 'r1',
        turns: [turn('user', 'q')]
      })
    )
    for (let i = 0; i < CONVERSATION_LIMIT_PER_OWNER - 2; i += 1) {
      h.assistants.push({ id: `sys-x${i}`, archived: false })
      ok(await service.open({ assistantId: `sys-x${i}` }))
    }
    ok(await service.open({ assistantId: 'sys-meeting' })) // the hidden shell is the 300th stored record
    h.assistants[0]!.archived = true
    const linked = await service.append({
      conversationId: first.conversation.id,
      assistantId: 'sys-sales',
      runId: 'r2',
      turns: [turn('user', 'q2')]
    })
    expect(ok(linked).linkedFrom).toBe(first.conversation.id)
  })

  it('hidden meeting shells do not count toward the cap when another thread is opened (U4b4)', async () => {
    const h = withMeeting()
    const service = h.newService()
    for (let i = 0; i < CONVERSATION_LIMIT_PER_OWNER - 1; i += 1) {
      h.assistants.push({ id: `sys-x${i}`, archived: false })
      ok(await service.open({ assistantId: `sys-x${i}` }))
    }
    ok(await service.open({ assistantId: 'sys-meeting' })) // the hidden shell is the last stored record
    expect(ok(await service.list()).conversations).toHaveLength(CONVERSATION_LIMIT_PER_OWNER - 1)
    const opened = await service.open({ assistantId: 'sys-general' })
    expect(ok(opened).created).toBe(true)
  })
})
