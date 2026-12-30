import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '@shared/ipc'
import type { MeetingExtraction } from '@shared/brain'
import { brainLookupFrom } from '../features/live-coach/coach-brain-context'
import { createBrainBriefPort } from '../features/live-coach/brief-brain-port'
import { buildOkfPayloadFromBrain } from './okf-daily-organizer'
import {
  AGENDA_MEMORY_FILE,
  MAX_AGENDA_RECORDS,
  enrichAgendaWithMeetingExtraction,
  forgetPersonFromAgendaMemory,
  queryAgendaMemory,
  readAgendaMemory,
  readAgendaPeopleSummary,
  recordAgendaEvents,
  resetAgendaMemoryCacheForTests,
  retractFromAgendaMemory,
  seeAgendaMemory,
  syncAgendaMemoryIfDue
} from './agenda-memory'
import { brainDir } from './brain-root'
import { buildBrainContextWithSources } from './context'
import { useStorageForTests } from '../infra/storage/meetings-storage'

/** The running app shows what its last look found; a test asks the disk unless it says otherwise. */
const running = vi.hoisted(() => ({ app: false }))
vi.mock('../infra/storage/known-files', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../infra/storage/known-files')>()),
  answersFromMemory: () => running.app
}))
vi.mock('../memory-partition/memory-access', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../memory-partition/memory-access')>()
  return {
    ...actual,
    assertMemoryOpen: () => undefined,
    noteStorePurge: () => undefined,
    memoryRelRoot: () => '.brain'
  }
})

vi.mock('./recall-status', () => ({
  brainRecallStatus: async () => 'ok' as const
}))

function makeSettings(dir: string): Settings {
  return {
    ...DEFAULT_SETTINGS,
    meetingsFolder: dir,
    encryptTranscripts: false
  }
}

describe('Past Agenda Memory for Mantu Intelligence & Live Coach', () => {
  let tmp: string
  let settings: Settings
  const nowMs = Date.parse('2026-12-01T15:00:00Z')

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'metis-agenda-mem-'))
    settings = makeSettings(tmp)
    resetAgendaMemoryCacheForTests()
  })

  afterEach(() => {
    resetAgendaMemoryCacheForTests()
    rmSync(tmp, { recursive: true, force: true })
  })

  it('records past agenda events with names, emails, timestamps, and skips private/confidential/cancelled/declined', async () => {
    const res = await recordAgendaEvents(
      settings,
      [
        {
          subject: 'Acme Q4 Pricing Review',
          startMs: Date.parse('2026-11-18T14:00:00Z'),
          endMs: Date.parse('2026-11-18T14:45:00Z'),
          allDay: false,
          online: true,
          location: 'Microsoft Teams',
          attendees: [
            { name: 'Sarah Chen', email: 'Sarah.Chen@acme.com', type: 'organizer' },
            { name: 'Marc Dupont', email: 'marc@acme.com', type: 'required' }
          ]
        },
        {
          subject: 'Private Doctor Appointment',
          startMs: Date.parse('2026-11-19T09:00:00Z'),
          endMs: Date.parse('2026-11-19T10:00:00Z'),
          allDay: false,
          sensitivity: 'private',
          attendees: [{ name: 'Dr Smith', email: 'doc@clinic.org' }]
        },
        {
          subject: 'Confidential Board Session',
          startMs: Date.parse('2026-11-19T11:00:00Z'),
          endMs: Date.parse('2026-11-19T12:00:00Z'),
          allDay: false,
          sensitivity: 'confidential',
          attendees: [{ name: 'Board Chair', email: 'chair@acme.com' }]
        },
        {
          subject: 'Cancelled Sync',
          startMs: Date.parse('2026-11-20T10:00:00Z'),
          endMs: Date.parse('2026-11-20T10:30:00Z'),
          allDay: false,
          isCancelled: true,
          attendees: [{ name: 'Nobody', email: 'no@acme.com' }]
        },
        {
          subject: 'Declined Invite',
          startMs: Date.parse('2026-11-20T12:00:00Z'),
          endMs: Date.parse('2026-11-20T12:30:00Z'),
          allDay: false,
          response: 'declined',
          attendees: [{ name: 'Declined', email: 'dec@acme.com' }]
        }
      ],
      { nowMs }
    )

    expect(res.saved).toBe(1)
    expect(res.total).toBe(1)

    const all = readAgendaMemory(settings)
    expect(all).toHaveLength(1)
    expect(all[0].subject).toBe('Acme Q4 Pricing Review')
    expect(all[0].date).toBe('2026-11-18')
    expect(all[0].durationMin).toBe(45)
    expect(all[0].orgs).toContain('acme')
    expect(all[0].domains).toContain('acme.com')
    expect(all[0].attendees).toEqual([
      { name: 'Sarah Chen', email: 'sarah.chen@acme.com', org: 'acme', role: 'organizer' },
      { name: 'Marc Dupont', email: 'marc@acme.com', org: 'acme', role: 'required' }
    ])

    // Repeated sync is completely idempotent (no duplicate record).
    const res2 = await recordAgendaEvents(
      settings,
      [
        {
          subject: 'Acme Q4 Pricing Review',
          startMs: Date.parse('2026-11-18T14:00:00Z'),
          endMs: Date.parse('2026-11-18T14:45:00Z'),
          allDay: false,
          attendees: [{ name: 'Sarah Chen', email: 'sarah.chen@acme.com', type: 'organizer' }]
        }
      ],
      { nowMs }
    )
    expect(res2.total).toBe(1)
  })

  it('cross-links Brain meeting extractions, preserves links on re-sync, and feeds Ask + Live Coach inlineCite', async () => {
    await recordAgendaEvents(
      settings,
      [
        {
          subject: 'Acme Q4 Pricing Review',
          startMs: Date.parse('2026-11-18T14:00:00Z'),
          endMs: Date.parse('2026-11-18T14:45:00Z'),
          allDay: false,
          attendees: [
            { name: 'Sarah Chen', email: 'sarah.chen@acme.com', type: 'organizer' },
            { name: 'Marc Dupont', email: 'marc@acme.com', type: 'required' }
          ]
        },
        {
          subject: 'Acme Architecture Kickoff',
          startMs: Date.parse('2026-11-04T10:00:00Z'),
          endMs: Date.parse('2026-11-04T11:00:00Z'),
          allDay: false,
          attendees: [{ name: 'Sarah Chen', email: 'sarah.chen@acme.com', type: 'required' }]
        }
      ],
      { nowMs }
    )

    const extraction = {
      title24: 'Acme Q4 Pricing Review',
      date: '2026-11-18',
      source_file: '2026-11-18-acme-pricing.md',
      topics: ['Q4 enterprise pricing', 'SSO rollout'],
      people: [{ name: 'Sarah Chen', role: 'VP Procurement', org: 'Acme' }],
      signals: [{ kind: 'objection', statement: 'Needs 15% volume discount before legal signoff' }],
      commitments: [{ by: 'Tony', text: 'Send revised tier sheet by Friday', due: 'Friday' }]
    } as unknown as MeetingExtraction

    const linked = await enrichAgendaWithMeetingExtraction(settings, extraction)
    expect(linked.linked).toBe(true)

    // Query by email directly -> returns both meetings with Sarah Chen, meeting count (2x), and covered summary.
    const hits = queryAgendaMemory(settings, 'When did I last meet sarah.chen@acme.com?', { nowMs })
    expect(hits.length).toBe(2)
    expect(hits[0].record.subject).toBe('Acme Q4 Pricing Review')
    expect(hits[0].line).toContain('sarah.chen@acme.com')
    expect(hits[0].line).toContain('(2x)')
    expect(hits[0].line).toContain('Needs 15% volume discount')
    expect(hits[0].line).toContain('"Acme Q4 Pricing Review" (2026-11-18)')

    // Confidential exclusion hides linked confidential meetings from queries and reads.
    const hidden = queryAgendaMemory(settings, 'sarah.chen@acme.com', {
      confidential: new Set(['2026-11-18-acme-pricing.md']),
      nowMs
    })
    expect(hidden.map((h) => h.record.subject)).toEqual(['Acme Architecture Kickoff'])

    // Verify full Ask + Live Coach pipeline (`buildBrainContextWithSources` -> `brainLookupFrom`).
    const ctx = await buildBrainContextWithSources(settings, 'sarah.chen@acme.com')
    expect(ctx.matched).toBe(true)
    expect(ctx.block).toContain('sarah.chen@acme.com')
    const coach = brainLookupFrom(ctx)
    expect(coach.ok).toBe(true)
    if (coach.ok) {
      expect(coach.hits.length).toBeGreaterThanOrEqual(2)
      expect(coach.hits[0].source).toBe('Acme Q4 Pricing Review')
      expect(coach.hits[0].date).toBe('2026-11-18')
    }

    // Verify Pre-Call Brief works from past agenda history even before any AccountEntity exists.
    const briefPort = createBrainBriefPort({
      settings: () => settings,
      recallStatus: async () => 'ok',
      confidential: async () => new Set(),
      accounts: async () => [],
      person: async () => null,
      deal: async () => null,
      ownOrg: () => 'mantu',
      ownDomains: () => ['mantu.com'],
      agendaHistory: (s, q) =>
        queryAgendaMemory(s, [q.title, ...q.orgs, ...q.domains].join(' '), {
          confidential: q.confidential,
          nowMs
        }).map((h) => h.record)
    })
    const brief = await briefPort.read({
      meetingKey: 'next-acme',
      title: 'Acme Contract Closing',
      orgs: ['acme'],
      domains: ['acme.com']
    })
    expect(brief.kind).toBe('ready')
    if (brief.kind === 'ready') {
      expect(brief.input.company).toBe('Acme')
      expect(brief.input.lastMeeting?.date).toBe('2026-11-18')
      expect(brief.input.people.some((p) => p.name === 'Sarah Chen' && p.role?.includes('sarah.chen@acme.com'))).toBe(
        true
      )
    }

    // Verify OKF payload carries attendee email + lastMet + past agenda meetings.
    const agendaPeople = readAgendaPeopleSummary(settings)
    const okf = buildOkfPayloadFromBrain(
      {
        index: {
          schema_version: 2,
          ingested: {},
          warnings: [],
          backfillRequested: false,
          replayPending: false,
          revision: 1,
          sourceRefreshRequested: false,
          dailyRunDate: '',
          dailyRunCount: 0
        },
        graph: { nodes: [], edges: [] },
        people: [],
        accounts: [],
        deals: [],
        // The linked meeting still exists; a record whose meeting is gone produces no page.
        meetings: [extraction],
        agendaHistory: readAgendaMemory(settings),
        agendaPeople
      },
      nowMs
    )
    const sarah = okf.people.find((p) => p.name === 'Sarah Chen')
    expect(sarah?.email).toBe('sarah.chen@acme.com')
    expect(sarah?.lastMet).toBe('2026-11-18')
    expect(sarah?.meetingCount).toBe(2)
    expect(okf.meetings.some((m) => m.title === 'Acme Q4 Pricing Review')).toBe(true)
  })

  /** The Weekly sync with Sarah Chen, one hour, at each of these moments. */
  const weekly = (...starts: string[]) =>
    starts.map((start) => ({
      subject: 'Weekly sync',
      startMs: Date.parse(start),
      endMs: Date.parse(start) + 3_600_000,
      allDay: false,
      attendees: [{ name: 'Sarah Chen', email: 'sarah.chen@acme.com', type: 'required' as const }]
    }))
  const heldOn = (date: string, file: string) =>
    ({
      title24: 'Weekly sync',
      date,
      source_file: file,
      topics: ['Pricing'],
      people: [{ name: 'Sarah Chen' }]
    }) as unknown as MeetingExtraction

  it('ties a weekly meeting to the event of its own week, by the moment the saved meeting began', async () => {
    await recordAgendaEvents(settings, weekly('2026-11-11T15:00:00Z', '2026-11-18T15:00:00Z', '2026-11-25T15:00:00Z'), {
      nowMs
    })
    const file = '2026-11-18_1002-weekly-sync.md'
    expect(await enrichAgendaWithMeetingExtraction(settings, heldOn('2026-11-18T15:02:11.000Z', file))).toEqual({
      linked: true
    })
    expect(
      readAgendaMemory(settings).flatMap((r) => (r.linkedMeetingFile ? [[r.date, r.linkedMeetingFile]] : []))
    ).toEqual([['2026-11-18', file]])
    // No event of that series was near this one: it belongs to none of them.
    expect(
      await enrichAgendaWithMeetingExtraction(settings, heldOn('2026-10-07T15:00:00.000Z', '2026-10-07_1100-weekly.md'))
    ).toEqual({ linked: false })
  })

  it('leaves the planned meeting alone when an unplanned call with the same person follows that day', async () => {
    await recordAgendaEvents(settings, weekly('2026-11-18T15:00:00Z'), { nowMs })
    const planned = heldOn('2026-11-18T15:02:11.000Z', '2026-11-18_1002-weekly-sync.md')
    expect(await enrichAgendaWithMeetingExtraction(settings, planned)).toEqual({ linked: true })
    const call = { ...heldOn('2026-11-18T20:30:00.000Z', '2026-11-18_1530-quick-call.md'), topics: ['Hiring'] }
    expect(await enrichAgendaWithMeetingExtraction(settings, call)).toEqual({ linked: false })
    const [event] = readAgendaMemory(settings)
    expect([event.linkedMeetingFile, event.coveredTopics]).toEqual(['2026-11-18_1002-weekly-sync.md', ['Pricing']])
  })

  it('takes the event a meeting began nearest to when two with the same people follow each other', async () => {
    const [first, second] = ['2026-11-18T15:00:00.000Z', '2026-11-18T16:00:00.000Z']
    await recordAgendaEvents(settings, weekly(first, second), { nowMs })
    const tied = () =>
      Object.fromEntries(readAgendaMemory(settings).map((r) => [r.startIso, r.linkedMeetingFile])) as Record<
        string,
        string
      >
    await enrichAgendaWithMeetingExtraction(settings, heldOn('2026-11-18T16:01:00.000Z', 'second.md'))
    expect(tied()).toEqual({ [first]: undefined, [second]: 'second.md' })
    await enrichAgendaWithMeetingExtraction(settings, heldOn('2026-11-18T14:58:00.000Z', 'first.md'))
    expect(tied()).toEqual({ [first]: 'first.md', [second]: 'second.md' })
  })

  it('does not show what an earlier version tied to the event of another week', async () => {
    await recordAgendaEvents(settings, weekly('2026-11-25T15:00:00Z'), { nowMs })
    const path = join(brainDir(settings), AGENDA_MEMORY_FILE)
    const store = JSON.parse(readFileSync(path, 'utf8'))
    Object.assign(store.records[0], {
      linkedMeetingFile: '2026-11-04_1000-weekly-sync.md',
      coveredTopics: ['Layoffs'],
      coveredSummary: 'Layoffs were discussed'
    })
    writeFileSync(path, JSON.stringify(store))
    resetAgendaMemoryCacheForTests()
    const hits = queryAgendaMemory(settings, 'sarah.chen@acme.com', { nowMs })
    expect(hits.length).toBe(1)
    expect(hits[0].line).not.toContain('ayoffs')
    // The file still knows the link, so deleting that meeting takes the words out of it.
    expect(await retractFromAgendaMemory(settings, '2026-11-04_1000-weekly-sync.md')).toBe(1)
    expect(readFileSync(path, 'utf8')).not.toContain('ayoffs')
  })

  it.each([
    ['America/Toronto', '2026-11-19T01:00:00Z', false, '2026-11-18 20:00 (60m)'],
    // A whole day, given as midnight in the time zone of the calendar or as midnight in UTC.
    ['Europe/Paris', '2026-11-17T23:00:00Z', true, '2026-11-18 (all day)'],
    ['America/Toronto', '2026-11-18T05:00:00Z', true, '2026-11-18 (all day)'],
    ['America/Toronto', '2026-11-18T00:00:00Z', true, '2026-11-18 (all day)']
  ])('names the day and the hour the person lived, in %s', async (zone, start, allDay, when) => {
    const before = process.env.TZ
    process.env.TZ = zone
    try {
      await recordAgendaEvents(settings, [{ ...weekly(start)[0], allDay }], { nowMs })
      const [hit] = queryAgendaMemory(settings, 'sarah.chen@acme.com', { nowMs })
      expect(hit.line).toContain(`Past agenda meeting ${when}`)
      expect(hit.line).toContain('"Weekly sync" (2026-11-18)')
    } finally {
      if (before === undefined) delete process.env.TZ
      else process.env.TZ = before
    }
  })

  it('erases a forgotten person across both named and email-only meetings (two-pass GDPR erasure)', async () => {
    await recordAgendaEvents(
      settings,
      [
        {
          subject: 'Project Nova Sync',
          startMs: Date.parse('2026-11-10T10:00:00Z'),
          endMs: Date.parse('2026-11-10T10:30:00Z'),
          allDay: false,
          attendees: [
            { name: 'Claire Moreau', email: 'cmoreau@nova.io' },
            { name: 'Alex Martin', email: 'alex@nova.io' }
          ]
        },
        {
          subject: 'Nova Follow-up',
          startMs: Date.parse('2026-11-12T10:00:00Z'),
          endMs: Date.parse('2026-11-12T10:30:00Z'),
          allDay: false,
          attendees: [
            { email: 'cmoreau@nova.io' }, // email-only appearance!
            { name: 'Alex Martin', email: 'alex@nova.io' }
          ]
        },
        {
          subject: '1:1 with Claire Moreau',
          startMs: Date.parse('2026-11-14T10:00:00Z'),
          endMs: Date.parse('2026-11-14T10:30:00Z'),
          allDay: false,
          attendees: [{ name: 'Claire Moreau', email: 'cmoreau@nova.io' }]
        }
      ],
      { nowMs }
    )

    const erased = await forgetPersonFromAgendaMemory(settings, ['Claire Moreau', 'claire-moreau'])
    expect(erased.scrubbedRecords).toBe(3)
    expect(erased.removedAttendees).toBe(3)

    // Neither name nor email remains anywhere in memory or on disk.
    expect(queryAgendaMemory(settings, 'Claire Moreau', { nowMs })).toHaveLength(0)
    expect(queryAgendaMemory(settings, 'cmoreau@nova.io', { nowMs })).toHaveLength(0)
    const rawDisk = readFileSync(join(brainDir(settings), AGENDA_MEMORY_FILE), 'utf8')
    expect(rawDisk.toLowerCase()).not.toContain('claire')
    expect(rawDisk.toLowerCase()).not.toContain('cmoreau@nova.io')
    // Alex Martin's non-1:1 meetings remain intact.
    expect(readAgendaMemory(settings)).toHaveLength(2)
  })

  it('enforces 500-record / 180-day cap and runs 50 O(1) queries well under low-end 4c/8GB latency budgets', async () => {
    const bulk = []
    for (let i = 0; i < 700; i++) {
      const startMs = nowMs - (i % 170) * 24 * 60 * 60_000 - i * 60_000
      bulk.push({
        subject: `Client Sync ${i} Org${i % 40}`,
        startMs,
        endMs: startMs + 30 * 60_000,
        allDay: false,
        attendees: [
          { name: `Contact ${i}`, email: `contact${i}@org${i % 40}.example.com`, type: 'required' },
          { name: 'Lead Partner', email: 'lead@mantu.example.com', type: 'organizer' }
        ]
      })
    }
    // Add one stale record > 180 days old that must be pruned.
    bulk.push({
      subject: 'Ancient Meeting 2025',
      startMs: nowMs - 220 * 24 * 60 * 60_000,
      endMs: nowMs - 220 * 24 * 60 * 60_000 + 30 * 60_000,
      allDay: false,
      attendees: [{ name: 'Old Person', email: 'old@ancient.example.com' }]
    })

    const saved = await recordAgendaEvents(settings, bulk, { nowMs })
    expect(saved.total).toBe(MAX_AGENDA_RECORDS)
    expect(queryAgendaMemory(settings, 'old@ancient.example.com', { nowMs })).toHaveLength(0)

    const diskPath = join(brainDir(settings), AGENDA_MEMORY_FILE)
    expect(existsSync(diskPath)).toBe(true)
    expect(statSync(diskPath).size).toBeLessThan(260_000)

    // Warm index once, then benchmark 50 O(1) lookups.
    queryAgendaMemory(settings, 'contact0@org0.example.com', { nowMs })
    const t0 = performance.now()
    for (let i = 0; i < 50; i++) {
      const hits = queryAgendaMemory(settings, `contact${i}@org${i % 40}.example.com`, { nowMs })
      expect(hits.length).toBeGreaterThanOrEqual(1)
    }
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(150) // 50 queries well under 3ms/query even on loaded CI / 4-core CPU
  })

  describe('after a start', () => {
    let reads = 0
    const shown = (): number => queryAgendaMemory(settings, 'sarah.chen@acme.com', { nowMs }).length

    /** One past meeting on the disk, in a file of this class whose bytes take until `arrived`. */
    async function start(presence: 'unknown' | 'dataless', arrived?: Promise<void>): Promise<void> {
      const startMs = Date.parse('2026-11-18T14:00:00Z')
      const attendees = [{ name: 'Sarah Chen', email: 'sarah.chen@acme.com' }]
      const past = { subject: 'Acme Q4 Pricing Review', startMs, endMs: startMs + 60_000, allDay: false, online: true }
      await recordAgendaEvents(settings, [{ ...past, location: '', attendees }], { nowMs })
      // A version this process has written counts as local where the check cannot tell.
      utimesSync(join(brainDir(settings), AGENDA_MEMORY_FILE), new Date(0), new Date(0))
      resetAgendaMemoryCacheForTests()
      reads = 0
      useStorageForTests({
        detector: { classify: async (files) => new Map(files.map((file) => [file.path, presence])) },
        fs: {
          readdir: (path) => readdir(path),
          realpath: (path) => realpath(path),
          stat: (path) => stat(path),
          lstat: async (path) => ({ isSymbolicLink: (await lstat(path)).isSymbolicLink() }),
          readFile: async (path) => {
            reads += 1
            await arrived
            return readFile(path)
          }
        }
      })
      running.app = true
    }
    afterEach(() => {
      running.app = false
      useStorageForTests()
    })

    it.each([
      'unknown',
      'dataless'
    ] as const)('is seen by two looks at once when its place on this device is %s', async (presence) => {
      await start(presence)
      await Promise.all([seeAgendaMemory(settings), seeAgendaMemory(settings)])
      expect(shown()).toBe(1)
      expect(reads).toBe(1)
    })

    it('is there when it arrives after the looks went on', async () => {
      let arrive = (): void => {}
      await start('dataless', new Promise((resolve) => (arrive = resolve)))
      await Promise.all([seeAgendaMemory(settings), seeAgendaMemory(settings)])
      expect(shown()).toBe(0)
      arrive()
      await vi.waitFor(() => expect(shown()).toBe(1))
      await seeAgendaMemory(settings)
      expect(shown()).toBe(1)
      expect(reads).toBe(1)
    }, 20_000)
  })

  it('throttles background sync to <= 1x per 30 minutes and coalesces concurrent flights', async () => {
    let calls = 0
    const fetcher = async () => {
      calls += 1
      await new Promise((r) => setTimeout(r, 15))
      return [
        {
          subject: 'Weekly Sync',
          startMs: nowMs - 3_600_000,
          endMs: nowMs - 1_800_000,
          allDay: false,
          attendees: [{ name: 'Jane Doe', email: 'jane@acme.com' }]
        }
      ]
    }
    const [a, b] = await Promise.all([
      syncAgendaMemoryIfDue(settings, fetcher, { nowMs }),
      syncAgendaMemoryIfDue(settings, fetcher, { nowMs })
    ])
    expect(calls).toBe(1)
    expect(a).toBe(1)
    expect(b).toBe(1)

    // Second call 5 minutes later is skipped by throttle.
    const c = await syncAgendaMemoryIfDue(settings, fetcher, { nowMs: nowMs + 5 * 60_000 })
    expect(calls).toBe(1)
    expect(c).toBe(0)

    // After 31 minutes, sync runs again.
    const d = await syncAgendaMemoryIfDue(settings, fetcher, { nowMs: nowMs + 31 * 60_000 })
    expect(calls).toBe(2)
    expect(d).toBe(1)
  })
})
