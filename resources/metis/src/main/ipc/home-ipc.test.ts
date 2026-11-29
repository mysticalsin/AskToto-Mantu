import { describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { GetResult } from '@shared/conversation-workspace'
import { HOME_IPC, HOME_WINDOW_CHANNELS, HomeSnapshotSchema } from '@shared/home'
import type { HomeReadModelDeps } from '../features/home/home-read-model'
import { readHomeCues, readHomeSnapshot } from '../features/home/home-read-model'
import { registerHomeIpc, type HomeIpcDeps } from './home-ipc'

const CONV = `c_${'a'.repeat(32)}`
const TURN = `t_${'b'.repeat(32)}`

const WORKSPACE: GetResult = {
  ok: true,
  rev: 3,
  selectedConversationId: CONV,
  counts: { unreadConversations: 1, readConversations: 0, archivedConversations: 0 },
  items: [
    {
      conversation: {
        id: CONV,
        assistantId: 'sys-sales',
        status: 'live',
        deadReason: null,
        linkedFrom: null,
        supersededBy: null,
        updatedAt: 5,
        turnCount: 2
      },
      unread: true,
      unreadTurns: 1,
      pinned: false,
      archived: false
    }
  ],
  pinnedAssistantIds: []
}

const ASSISTANT = {
  assistantId: 'sys-sales',
  name: 'Sales',
  base: 'sales',
  instructions: 'SECRET-INSTRUCTIONS-SENTINEL',
  createdAt: 1,
  updatedAt: 1,
  revision: 1,
  archived: false,
  system: true
}

function readModel(over: Partial<HomeReadModelDeps> = {}): HomeReadModelDeps {
  return {
    requireAuth: () => true,
    workspace: { get: async () => WORKSPACE },
    assistants: { list: async () => ({ ok: true, assistants: [ASSISTANT] }) },
    mode: () => 'sales',
    quietMode: () => 'calls-and-screen-sharing',
    quietPolicy: () => ({
      toast: 'allow',
      sound: 'allow',
      spokenReply: 'allow',
      proactiveSuggestion: 'allow',
      autoAnswerCard: 'allow',
      coachCue: 'allow'
    }),
    listening: () => false,
    screenShare: () => ({ state: 'unknown' }),
    ...over
  }
}

describe('Home read model (G51)', () => {
  it('composes the workspace, the assistants and the role cues, and never sends instructions', async () => {
    const snap = await readHomeSnapshot(readModel())
    expect(HomeSnapshotSchema.safeParse(snap).success).toBe(true)
    expect(snap.ok && snap.workspace.selectedConversationId).toBe(CONV)
    expect(snap.ok && snap.cues).toEqual({
      role: { assistantId: 'sys-sales', name: 'Sales' },
      meeting: 'idle',
      quiet: { mode: 'calls-and-screen-sharing', active: false, share: 'unknown' }
    })
    expect(JSON.stringify(snap)).not.toContain('SECRET-INSTRUCTIONS-SENTINEL')
  })

  it('signed out and an unreadable workspace are refusals, not empty lists', async () => {
    expect(await readHomeSnapshot(readModel({ requireAuth: () => false }))).toEqual({ ok: false, reason: 'signed-out' })
    expect(
      await readHomeSnapshot(readModel({ workspace: { get: async () => ({ ok: false, reason: 'unavailable' }) } }))
    ).toEqual({ ok: false, reason: 'unavailable' })
    expect(
      await readHomeSnapshot(
        readModel({
          workspace: {
            get: async () => {
              throw new Error('boom')
            }
          }
        })
      )
    ).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('an unreadable assistant list degrades to no names, never a guessed one', async () => {
    const snap = await readHomeSnapshot(
      readModel({ assistants: { list: async () => ({ ok: false, reason: 'unavailable' }) } })
    )
    expect(snap.ok && snap.assistantsAvailable).toBe(false)
    expect(snap.ok && snap.cues.role).toEqual({ assistantId: 'sys-sales', name: null })
  })

  it('cues: recording while listening, quiet active when any channel is held back, no role without a mode', () => {
    const cues = readHomeCues(
      readModel({
        mode: () => null,
        listening: () => true,
        quietMode: () => 'always',
        quietPolicy: () => ({
          toast: 'defer',
          sound: 'drop',
          spokenReply: 'drop',
          proactiveSuggestion: 'defer',
          autoAnswerCard: 'defer',
          coachCue: 'defer'
        })
      }),
      []
    )
    expect(cues).toEqual({
      role: null,
      meeting: 'recording',
      quiet: { mode: 'always', active: true, share: 'unknown' }
    })
  })

  it('a throwing cue source degrades only that cue', () => {
    const cues = readHomeCues(
      readModel({
        listening: () => {
          throw new Error('x')
        }
      }),
      null
    )
    expect(cues.meeting).toBe('idle')
    expect(cues.role).toEqual({ assistantId: 'sys-sales', name: null })
  })
})

type Handler = (event: IpcMainInvokeEvent, raw?: unknown) => unknown

function register(over: Partial<HomeIpcDeps> = {}) {
  const handlers = new Map<string, Handler>()
  const HOME_SENDER = {}
  const workspace = {
    select: vi.fn(async () => ({ ok: true, rev: 4 })),
    markRead: vi.fn(async () => ({ ok: true, rev: 5 })),
    markUnread: vi.fn(async () => ({ ok: true, rev: 6 })),
    setArchived: vi.fn(async () => ({ ok: true, rev: 7 })),
    setPinned: vi.fn(async () => ({ ok: true, rev: 8 })),
    search: vi.fn(async () => ({ ok: true, hits: [], truncated: false }))
  }
  const conversations = { history: vi.fn(async () => ({ ok: false, reason: 'not-found' }) as const) }
  const runtime = {
    open: vi.fn(() => 'opened' as const),
    isHomeSender: (e: { sender: unknown }) => e.sender === HOME_SENDER
  }
  const denied = vi.fn()
  const assertMainWindow = vi.fn((e: IpcMainInvokeEvent) => {
    if ((e as unknown as { sender: unknown }).sender !== 'MAIN') throw new Error('IPC denied: not main')
  })
  registerHomeIpc({
    ipcMain: { handle: (channel: string, fn: Handler) => void handlers.set(channel, fn) } as never,
    assertMainWindow,
    runtime,
    readModel: readModel(),
    workspace: workspace as never,
    conversations: conversations as never,
    denied,
    ...over
  })
  const call = (channel: string, sender: unknown, raw?: unknown) =>
    (handlers.get(channel) as Handler)({ sender } as unknown as IpcMainInvokeEvent, raw)
  return { handlers, call, workspace, conversations, runtime, denied, HOME_SENDER, assertMainWindow }
}

describe('Home IPC (G51)', () => {
  it('registers exactly the open channel and the Home window channels', () => {
    const t = register()
    expect([...t.handlers.keys()].sort()).toEqual([HOME_IPC.open, ...HOME_WINDOW_CHANNELS].sort())
  })

  it('the overlay may only open Home; open checks the main window and takes no payload', async () => {
    const t = register()
    expect(await t.call(HOME_IPC.open, 'MAIN')).toBe(true)
    expect(t.runtime.open).toHaveBeenCalledWith('notch')
    expect(await t.call(HOME_IPC.open, 'MAIN', { reason: 'x' })).toBe(false)
    expect(() => t.call(HOME_IPC.open, t.HOME_SENDER)).toThrow(/denied/)
  })

  it('every Home channel refuses any sender but the Home window, the overlay included, before reading anything', async () => {
    const t = register()
    for (const channel of HOME_WINDOW_CHANNELS) {
      await expect(t.call(channel, 'MAIN')).rejects.toThrow(/not the Home window/)
    }
    expect(t.denied).toHaveBeenCalledTimes(HOME_WINDOW_CHANNELS.length)
    expect(t.workspace.select).not.toHaveBeenCalled()
  })

  it('validates payloads strictly: an owner key or a stray field is invalid', async () => {
    const t = register()
    expect(await t.call(HOME_IPC.select, t.HOME_SENDER, { conversationId: CONV, ownerKey: 'x' })).toEqual({
      ok: false,
      reason: 'invalid'
    })
    expect(await t.call(HOME_IPC.markRead, t.HOME_SENDER, { conversationId: CONV })).toEqual({
      ok: false,
      reason: 'invalid'
    })
    expect(await t.call(HOME_IPC.snapshot, t.HOME_SENDER, { any: 1 })).toEqual({ ok: false, reason: 'invalid' })
    expect(t.workspace.select).not.toHaveBeenCalled()
  })

  it('delegates to the same workspace and conversation services the overlay uses', async () => {
    const t = register()
    expect(await t.call(HOME_IPC.select, t.HOME_SENDER, { conversationId: CONV })).toEqual({ ok: true, rev: 4 })
    await t.call(HOME_IPC.markRead, t.HOME_SENDER, { conversationId: CONV, throughTurnId: TURN })
    await t.call(HOME_IPC.markUnread, t.HOME_SENDER, { conversationId: CONV })
    await t.call(HOME_IPC.setArchived, t.HOME_SENDER, { conversationId: CONV, archived: true })
    await t.call(HOME_IPC.setPinned, t.HOME_SENDER, { kind: 'conversation', id: CONV, pinned: true })
    await t.call(HOME_IPC.search, t.HOME_SENDER, { query: 'budget', limit: 20 })
    await t.call(HOME_IPC.history, t.HOME_SENDER, { conversationId: CONV, limit: 50 })
    expect(t.workspace.markRead).toHaveBeenCalledWith({ conversationId: CONV, throughTurnId: TURN })
    expect(t.workspace.markUnread).toHaveBeenCalledWith({ conversationId: CONV })
    expect(t.workspace.setArchived).toHaveBeenCalledWith({ conversationId: CONV, archived: true })
    expect(t.workspace.setPinned).toHaveBeenCalledWith({ kind: 'conversation', id: CONV, pinned: true })
    expect(t.workspace.search).toHaveBeenCalledWith({ query: 'budget', limit: 20 })
    expect(t.conversations.history).toHaveBeenCalledWith({ conversationId: CONV, limit: 50 })
    const snap = await t.call(HOME_IPC.snapshot, t.HOME_SENDER)
    expect((snap as { ok: boolean }).ok).toBe(true)
  })

  it('signed out answers a typed refusal; a service throw answers unavailable', async () => {
    const signedOut = register({ readModel: readModel({ requireAuth: () => false }) })
    expect(await signedOut.call(HOME_IPC.select, signedOut.HOME_SENDER, { conversationId: CONV })).toEqual({
      ok: false,
      reason: 'signed-out'
    })
    const t = register()
    t.workspace.select.mockRejectedValueOnce(new Error('disk'))
    expect(await t.call(HOME_IPC.select, t.HOME_SENDER, { conversationId: CONV })).toEqual({
      ok: false,
      reason: 'unavailable'
    })
  })
})
