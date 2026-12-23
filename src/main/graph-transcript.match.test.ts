import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./auth', () => ({
  authStatus: vi.fn(() => ({ signedIn: true })),
  getGraphToken: vi.fn(async () => 'graph-token')
}))
vi.mock('./logger', () => ({ mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { fetchTeamsTranscriptForMeeting } from './graph-transcript'

const at = (time: string): number => Date.parse(`2026-12-07T${time}:00Z`)
const event = (series: string, from: string, to: string) => ({
  start: { dateTime: `2026-12-07T${from}:00.0000000` },
  end: { dateTime: `2026-12-07T${to}:00.0000000` },
  onlineMeeting: { joinUrl: `https://teams.example/${series}` }
})

function stubGraph(events: unknown[], transcripts: Record<string, Array<{ id: string; createdDateTime: string }>>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = decodeURIComponent(input)
      if (url.includes('/calendarView')) return Response.json({ value: events })
      const joined = /teams\.example\/([\w-]+)'/.exec(url)
      if (joined) return Response.json({ value: [{ id: `meeting-${joined[1]}` }] })
      const content = /transcripts\/([\w-]+)\/content/.exec(url)
      if (content) return new Response(`WEBVTT\n\n00:00:05.000 --> 00:00:09.000\n<v Alice Martin>${content[1]}</v>\n`)
      const listed = /meeting-([\w-]+)\/transcripts/.exec(url)
      return Response.json({ value: transcripts[listed?.[1] ?? ''] ?? [] })
    })
  )
}

describe('fetchTeamsTranscriptForMeeting: the meeting that was recorded', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('takes the event with the most overlap, not the one that ended as recording began', async () => {
    stubGraph([event('previous', '09:00', '10:00'), event('current', '10:00', '11:00')], {
      previous: [{ id: 'tr-previous', createdDateTime: '2026-12-07T09:00:00Z' }],
      current: [{ id: 'tr-current', createdDateTime: '2026-12-07T10:00:00Z' }]
    })
    const got = await fetchTeamsTranscriptForMeeting({ startedAt: at('09:58'), endedAt: at('10:55') })
    expect(got?.entries.map((e) => e.text)).toEqual(['tr-current'])
  })

  it('stays pending while only an earlier occurrence has a transcript', async () => {
    stubGraph([event('weekly', '10:00', '10:30')], {
      weekly: [{ id: 'tr-last-week', createdDateTime: '2026-11-30T10:00:00Z' }]
    })
    await expect(fetchTeamsTranscriptForMeeting({ startedAt: at('10:00'), endedAt: at('10:30') })).resolves.toBeNull()
  })

  it('times cues from the start of the transcription, not from when Métis was started', async () => {
    stubGraph([event('weekly', '10:00', '10:30')], {
      weekly: [{ id: 'tr-today', createdDateTime: '2026-12-07T10:00:00Z' }]
    })
    const got = await fetchTeamsTranscriptForMeeting({ startedAt: at('10:05'), endedAt: at('10:30') })
    expect(got?.entries[0]?.tSec).toBe(at('10:00') / 1000 + 5)
  })

  it('prefers the meeting that was recorded over an all-day event that contains it', async () => {
    stubGraph([event('all-day', '00:00', '23:59'), event('current', '10:00', '11:00')], {
      current: [{ id: 'tr-current', createdDateTime: '2026-12-07T10:00:00Z' }]
    })
    const got = await fetchTeamsTranscriptForMeeting({ startedAt: at('09:59'), endedAt: at('11:02') })
    expect(got?.entries.map((e) => e.text)).toEqual(['tr-current'])
  })

  it('tries the other meeting at the same time when the first has no transcript', async () => {
    stubGraph([event('quiet', '10:00', '11:00'), event('recorded', '10:00', '11:00')], {
      recorded: [{ id: 'tr-recorded', createdDateTime: '2026-12-07T10:00:00Z' }]
    })
    const got = await fetchTeamsTranscriptForMeeting({ startedAt: at('10:00'), endedAt: at('11:00') })
    expect(got?.entries.map((e) => e.text)).toEqual(['tr-recorded'])
  })

  it('gives no names when two meetings at the same time both have a transcript', async () => {
    stubGraph([event('one', '10:00', '11:00'), event('two', '10:00', '11:00')], {
      one: [{ id: 'tr-one', createdDateTime: '2026-12-07T10:00:00Z' }],
      two: [{ id: 'tr-two', createdDateTime: '2026-12-07T10:00:00Z' }]
    })
    await expect(fetchTeamsTranscriptForMeeting({ startedAt: at('10:00'), endedAt: at('11:00') })).resolves.toBeNull()
  })
})
