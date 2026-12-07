import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./auth', () => ({
  authStatus: vi.fn(() => ({ configured: true, signedIn: true, enforced: false })),
  getGraphTokenOutcome: vi.fn(async () => ({ ok: false, reason: 'no_account' }))
}))
vi.mock('./brain/ingest', () => ({ enqueueIngest: vi.fn() }))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))
vi.mock('./store', () => ({ getSettings: vi.fn() }))
vi.mock('./transcripts', () => ({ saveMeeting: vi.fn() }))

import { DEFAULT_SETTINGS, type SaveMeeting } from '@shared/ipc'
import { pullTeamsTranscripts, type TeamsTranscriptSyncDeps } from './teams-transcript-sync'

const temps: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'teams-sync-'))
  temps.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
  temps.length = 0
})

const SAMPLE_VTT = [
  'WEBVTT',
  '',
  '00:00:02.000 --> 00:00:06.500',
  '<v Tony K>Welcome everyone, let us review the Q3 AI roadmap.</v>',
  '',
  '00:00:07.000 --> 00:00:12.000',
  '<v Alice Martin>Sounds good. We need the compact installer ready by Friday.</v>',
  ''
].join('\n')

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

function makeDeps(overrides: Partial<TeamsTranscriptSyncDeps> = {}): {
  deps: TeamsTranscriptSyncDeps
  saved: SaveMeeting[]
  ingested: string[]
  storeDir: string
} {
  const storeDir = makeTempDir()
  const saved: SaveMeeting[] = []
  const ingested: string[] = []
  const deps: TeamsTranscriptSyncDeps = {
    now: () => Date.parse('2026-12-07T15:00:00Z'),
    getTokenOutcome: vi.fn(async () => ({ ok: true as const, token: 'tok-graph' })),
    getUserIdentity: () => ({ name: 'Tony K', email: 'tony.k@mantu.com' }),
    getSettings: () => ({ ...DEFAULT_SETTINGS, meetingsFolder: storeDir }),
    saveMeeting: vi.fn(async (_settings, meeting) => {
      saved.push(meeting)
      return join(storeDir, `2026-12-07-${saved.length}.md`)
    }),
    enqueueIngest: vi.fn((filePath) => {
      ingested.push(filePath)
    }),
    fetch: vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/me/calendarView')) {
        return jsonResponse({
          value: [
            {
              subject: 'Q3 AI Roadmap Sync',
              isCancelled: false,
              start: { dateTime: '2026-12-07T10:00:00.0000000' },
              end: { dateTime: '2026-12-07T10:30:00.0000000' },
              onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/19%3Ameeting_1%40thread.v2/0' }
            },
            {
              subject: 'Cancelled Standup',
              isCancelled: true,
              start: { dateTime: '2026-12-07T09:00:00.0000000' },
              end: { dateTime: '2026-12-07T09:15:00.0000000' },
              onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/19%3Ameeting_2%40thread.v2/0' }
            }
          ]
        })
      }
      if (url.includes('/me/onlineMeetings?$filter=')) {
        return jsonResponse({ value: [{ id: 'meeting-graph-id-1' }] })
      }
      if (url.includes('/transcripts/tr-2/content')) {
        return new Response(SAMPLE_VTT, { status: 200, headers: { 'Content-Type': 'text/vtt' } })
      }
      if (url.includes('/transcripts')) {
        return jsonResponse({
          value: [
            { id: 'tr-1', createdDateTime: '2026-12-07T10:25:00Z' },
            { id: 'tr-2', createdDateTime: '2026-12-07T10:32:00Z' }
          ]
        })
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch,
    storeDir: () => storeDir,
    log: vi.fn(),
    ...overrides
  }
  return { deps, saved, ingested, storeDir }
}

describe('pullTeamsTranscripts', () => {
  it('pulls Teams transcripts, maps speakers, saves to Métis, indexes brain, and deduplicates repeat pulls', async () => {
    const { deps, saved, ingested, storeDir } = makeDeps()

    const first = await pullTeamsTranscripts({ days: 30 }, deps)
    expect(first.ok).toBe(true)
    expect(first.checked).toBe(1)
    expect(first.imported).toBe(1)
    expect(first.skipped).toBe(0)
    expect(first.meetings).toHaveLength(1)
    expect(first.meetings?.[0].title).toBe('Q3 AI Roadmap Sync')

    expect(saved).toHaveLength(1)
    expect(saved[0].title).toBe('Q3 AI Roadmap Sync')
    expect(saved[0].durationMs).toBe(30 * 60_000)
    expect(saved[0].lines).toHaveLength(2)
    expect(saved[0].lines[0]).toMatchObject({
      speaker: 'you',
      name: 'Tony K',
      nameState: 'confirmed',
      text: 'Welcome everyone, let us review the Q3 AI roadmap.'
    })
    expect(saved[0].lines[1]).toMatchObject({
      speaker: 'them',
      name: 'Alice Martin',
      nameState: 'confirmed',
      text: 'Sounds good. We need the compact installer ready by Friday.'
    })
    expect(ingested).toHaveLength(1)

    // Store persists hashed IDs only (no raw Graph IDs on disk).
    const rawStore = readFileSync(join(storeDir, 'teams-transcripts-synced.json'), 'utf8')
    expect(rawStore).not.toContain('meeting-graph-id-1')
    expect(rawStore).not.toContain('tr-2')

    // Second pull skips the already-imported transcript cleanly.
    const second = await pullTeamsTranscripts({ days: 30 }, deps)
    expect(second.ok).toBe(true)
    expect(second.checked).toBe(1)
    expect(second.imported).toBe(0)
    expect(second.skipped).toBe(1)
    expect(saved).toHaveLength(1)
  })

  it('returns needsSignIn when no Microsoft account is connected', async () => {
    const { deps } = makeDeps({
      getTokenOutcome: vi.fn(async () => ({ ok: false as const, reason: 'no_account' as const }))
    })
    const res = await pullTeamsTranscripts({}, deps)
    expect(res.ok).toBe(false)
    expect(res.needsSignIn).toBe(true)
    expect(res.error).toContain('Sign in')
  })

  it('returns needsConsent when transcript permissions are not approved by IT', async () => {
    const { deps } = makeDeps({
      getTokenOutcome: vi.fn(async (scopes) =>
        scopes.includes('Calendars.Read')
          ? { ok: true as const, token: 'cal-tok' }
          : { ok: false as const, reason: 'interaction_required' as const }
      )
    })
    const res = await pullTeamsTranscripts({}, deps)
    expect(res.ok).toBe(false)
    expect(res.needsConsent).toBe(true)
    expect(res.error).toContain('OnlineMeetingTranscript.Read.All')
  })

  it('surfaces needsConsent when Graph returns 403 on onlineMeetings', async () => {
    const { deps } = makeDeps({
      fetch: vi.fn(async (input) => {
        const url = String(input)
        if (url.includes('/me/calendarView')) {
          return jsonResponse({
            value: [
              {
                subject: 'Weekly Review',
                isCancelled: false,
                start: { dateTime: '2026-12-07T10:00:00' },
                end: { dateTime: '2026-12-07T10:30:00' },
                onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/19%3Ameeting_9%40thread.v2/0' }
              }
            ]
          })
        }
        return new Response('Forbidden', { status: 403 })
      }) as unknown as typeof fetch
    })
    const res = await pullTeamsTranscripts({}, deps)
    expect(res.ok).toBe(false)
    expect(res.needsConsent).toBe(true)
    expect(res.checked).toBe(1)
  })
})
