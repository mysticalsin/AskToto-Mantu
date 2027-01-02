import { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

const settings = vi.hoisted(() => ({ requireConsentIndicator: true, asrLanguage: 'auto', outputLanguage: 'en' }))
const graph = vi.hoisted(() => ({ token: null as string | null, signedIn: false }))
vi.mock('electron')
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))
vi.mock('./store', () => ({ getSettings: () => settings }))
vi.mock('./auth', () => ({ getGraphToken: async () => graph.token, authStatus: () => ({ signedIn: graph.signedIn }) }))
vi.mock('./teams-meeting-presence', () => ({ tryTeamsPresenceJoin: async () => ({ status: 'skipped' }) }))
vi.mock('./open-window-titles', () => ({ openWindowTitles: async () => ['Weekly review | Microsoft Teams'] }))

import { stopTeamsObjectionWatch, tellTeamsMeetingChat } from './teams-meeting-notice'

afterEach(() => {
  stopTeamsObjectionWatch()
  vi.unstubAllGlobals()
})

// With the app's own wiring: a late require found no settings in the built app, and nobody saw it.
describe("the notice reads the person's settings", () => {
  it('waits to be dismissed until the listening reminder is turned off', async () => {
    const send = vi.fn()
    Object.assign(BrowserWindow, { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send } }] })
    await tellTeamsMeetingChat(true)
    settings.requireConsentIndicator = false
    await tellTeamsMeetingChat(true)
    // Signed in, but no token for the calendar: a meeting may be running that nobody told.
    graph.signedIn = true
    await tellTeamsMeetingChat(true)
    expect(send.mock.calls.map(([, line]) => line.sticky)).toEqual([true, undefined, true])
  })

  it('speaks the language chosen for speech after the English text', async () => {
    graph.token = 'tok'
    settings.asrLanguage = 'fr'
    const at = Date.now()
    const row = {
      subject: 'Weekly review',
      start: { dateTime: new Date(at - 60_000).toISOString() },
      end: { dateTime: new Date(at + 30 * 60_000).toISOString() },
      onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/19%3Ameeting_fr%40thread.v2/0' }
    }
    const posted: string[] = []
    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') posted.push(String(init.body))
      return new Response(JSON.stringify(String(url).includes('calendarView') ? { value: [row] } : { id: '1' }))
    })
    expect(await tellTeamsMeetingChat(true)).toBe('posted')
    expect(posted.join()).toMatch(/enregistr/i)
  })
})
