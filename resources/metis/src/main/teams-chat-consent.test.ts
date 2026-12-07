import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./auth', () => ({ getGraphToken: vi.fn(async () => null) }))
vi.mock('./logger', () => ({ mainLog: { info: vi.fn() } }))

import {
  CONSENT_STOPPED_LINE,
  CONSENT_UNREADABLE_LINE,
  type ConsentWatchDeps,
  currentConsentWatch,
  findRefusal,
  isRefusal,
  startConsentWatch,
  stopConsentWatch
} from './teams-chat-consent'

const ME = 'me-id'
const OTHER = 'other-id'
const SINCE = Date.parse('2026-12-04T09:00:00Z')

const msg = (content: string, from = OTHER, at = '2026-12-04T09:01:00Z') => ({
  messageType: 'message',
  createdDateTime: at,
  from: { user: { id: from } },
  body: { content }
})

describe('refusal detection [MEETINGS-AC-24]', () => {
  it('reads French and English refusals, HTML included', () => {
    for (const text of [
      'non',
      'Non.',
      'Non, merci',
      'NO',
      '<p>Je refuse</p>',
      "Je m'oppose à l'enregistrement",
      'je ne suis pas d&#39;accord',
      'Arrêtez l’enregistrement svp',
      'please stop recording',
      "I don't consent",
      'nope'
    ]) {
      expect(isRefusal(text), text).toBe(true)
    }
  })

  it('does not stop on agreement or unrelated talk', () => {
    for (const text of ['oui', 'ok', 'Pas de souci', 'no problem', 'nonobstant le planning', 'bonjour', 'noted', '']) {
      expect(isRefusal(text), text).toBe(false)
    }
  })

  it('ignores the person’s own replies, system events and replies older than the question', () => {
    expect(findRefusal([msg('non', ME)], ME, SINCE)).toBe(false)
    expect(findRefusal([{ ...msg('non'), messageType: 'systemEventMessage' }], ME, SINCE)).toBe(false)
    expect(findRefusal([msg('non', OTHER, '2026-12-04T08:00:00Z')], ME, SINCE)).toBe(false)
    expect(findRefusal([msg('non')], ME, SINCE)).toBe(true)
  })
})

function harness(replies: unknown[], opts: { readToken?: string | null; recording?: boolean; readStatus?: number } = {}) {
  const timers: Array<() => void> = []
  const lines: string[] = []
  const logs: string[] = []
  const posts: string[] = []
  let recording = opts.recording ?? true
  const stopRecording = vi.fn(() => {
    recording = false
  })
  const deps: ConsentWatchDeps = {
    now: () => SINCE + 60_000,
    getToken: async (scopes) =>
      scopes[0] === 'Chat.Read' || scopes[0] === 'ChatMessage.Read'
        ? opts.readToken === undefined
          ? 'read'
          : opts.readToken
        : 't',
    fetch: (async (url: string, init?: RequestInit) => {
      if (url.includes('/me?')) return new Response(JSON.stringify({ id: ME }))
      if (init?.method === 'POST') {
        posts.push(String(init.body))
        return new Response('{}', { status: 201 })
      }
      if (opts.readStatus) return new Response(JSON.stringify({ error: { code: 'Forbidden', message: 'x' } }), { status: opts.readStatus })
      return new Response(JSON.stringify({ value: replies }))
    }) as typeof fetch,
    log: (m) => logs.push(m),
    stopRecording,
    isRecording: () => recording,
    notify: (l) => lines.push(l),
    setTimer: (fn) => {
      timers.push(fn)
      return timers.length
    },
    clearTimer: () => undefined
  }
  const tick = async (): Promise<void> => {
    const fn = timers.shift()
    fn?.()
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
  }
  return { deps, tick, lines, logs, posts, stopRecording, timers }
}

describe('consent watch [MEETINGS-AC-25]', () => {
  afterEach(() => stopConsentWatch())

  it('stops Listen, tells the person and the chat when another participant refuses', async () => {
    const h = harness([msg('Non, je refuse')])
    startConsentWatch('19:meeting_x@thread.v2', SINCE, h.deps)
    await h.tick()
    expect(h.stopRecording).toHaveBeenCalledTimes(1)
    expect(h.lines).toEqual([CONSENT_STOPPED_LINE])
    expect(h.posts).toHaveLength(1)
    expect(currentConsentWatch()).toBeNull()
    expect(h.logs.join(' ')).not.toContain('je refuse')
  })

  it('keeps watching while nobody objects', async () => {
    const h = harness([msg('ok pour moi')])
    startConsentWatch('19:meeting_x@thread.v2', SINCE, h.deps)
    await h.tick()
    expect(h.stopRecording).not.toHaveBeenCalled()
    expect(h.timers).toHaveLength(1)
  })

  it('says once that the chat cannot be read without Chat.Read', async () => {
    const h = harness([msg('non')], { readToken: null })
    startConsentWatch('19:meeting_x@thread.v2', SINCE, h.deps)
    await h.tick()
    await h.tick()
    expect(h.stopRecording).not.toHaveBeenCalled()
    expect(h.lines).toEqual([CONSENT_UNREADABLE_LINE])
  })

  it('says once that objections cannot be read when Graph refuses the chat, logging only the error code', async () => {
    const h = harness([msg('non')], { readStatus: 403 })
    startConsentWatch('19:meeting_x@thread.v2', SINCE, h.deps)
    await h.tick()
    await h.tick()
    expect(h.stopRecording).not.toHaveBeenCalled()
    expect(h.lines).toEqual([CONSENT_UNREADABLE_LINE])
    expect(h.logs).toContain('[teams-consent] read:http_403 Forbidden')
    expect(h.logs.join(' ')).not.toContain(' x')
  })

  it('ends when Listen has stopped', async () => {
    const h = harness([], { recording: false })
    startConsentWatch('19:meeting_x@thread.v2', SINCE, h.deps)
    await h.tick()
    expect(currentConsentWatch()).toBeNull()
  })
})
