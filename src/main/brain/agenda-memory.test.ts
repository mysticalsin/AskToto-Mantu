import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '@shared/ipc'
import { MeetingExtractionSchema, type MeetingExtraction } from '@shared/brain'
import type { CalendarEventWithAttendees, CalendarHistory } from '../calendar'
import { brainLookupFrom } from '../features/live-coach/coach-brain-context'
import { createBrainBriefPort } from '../features/live-coach/brief-brain-port'
import { clearRecordingInvites, pinRecordingInvite } from '../recording-invite'
import { savedMeeting } from './agenda-confidential'
import { recordingMark } from './agenda-covered'
import { agendaEventId } from './agenda-match'
import { buildOkfPayloadFromBrain } from './okf-daily-organizer'
import {
  AGENDA_MEMORY_FILE,
  MAX_AGENDA_RECORDS,
  enrichAgendaWithMeetingExtraction,
  forgetPersonFromAgendaMemory,
  keepOnlyTheCalendar,
  noteFromFiles,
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
import { purgeBrain } from './store'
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

/** A look at the calendar that found these events and nothing else. */
const only = (events: CalendarEventWithAttendees[]): CalendarHistory => ({ events, since: 0, until: Infinity })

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
    useStorageForTests()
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

    const booked = agendaEventId({ subject: 'Acme Q4 Pricing Review', startMs: Date.parse('2026-11-18T14:00:00Z') })
    const linked = await enrichAgendaWithMeetingExtraction(settings, extraction, { event: booked })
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
      start,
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
  /** A meeting that is not stored, as the reader hands it over. */
  const leftOut = (reason: NonNullable<MeetingExtraction['retention_skipped']>, file: string): MeetingExtraction => ({
    ...MeetingExtractionSchema.parse({ retention_skipped: reason }),
    source_file: file
  })
  /** What each event shows of its recording. */
  const tied = () =>
    readAgendaMemory(settings).flatMap((r) =>
      r.linkedMeetingFile || r.coveredTopics ? [[r.date, r.linkedMeetingFile, r.coveredTopics]] : []
    )

  it('ties a recording to the event it was booked as, and to no other', async () => {
    const events = weekly('2026-11-11T15:00:00Z', '2026-11-18T15:00:00Z', '2026-11-25T15:00:00Z')
    await recordAgendaEvents(settings, events, { nowMs })
    const meeting = heldOn('2026-11-18T15:02:11.000Z', '2026-11-18_1002-weekly-sync.md')
    // The same title, people and hour are no booking: an unplanned call can have all three.
    expect(await enrichAgendaWithMeetingExtraction(settings, meeting)).toEqual({ linked: false })
    expect(tied()).toEqual([])
    expect(await enrichAgendaWithMeetingExtraction(settings, meeting, { event: agendaEventId(events[1]) })).toEqual({
      linked: true
    })
    // The calendar is read again.
    await recordAgendaEvents(settings, events, { nowMs })
    expect(tied()).toEqual([['2026-11-18', '2026-11-18_1002-weekly-sync.md', ['Pricing']]])
    const theirs = { ...meeting, source_team: 'Sales', topics: ['Hiring'] }
    expect(await enrichAgendaWithMeetingExtraction(settings, theirs, { event: agendaEventId(events[2]) })).toEqual({
      linked: false
    })
  })

  it('takes the event from the recording when the calendar was not read since', async () => {
    const [event, secret] = weekly('2026-11-18T15:00:00Z', '2026-11-25T15:00:00Z')
    const booked = (startedAt: number, data: CalendarEventWithAttendees) => {
      const id = agendaEventId(data)
      pinRecordingInvite(startedAt, { operatorName: null, attendees: [], subject: data.subject, event: { id, data } })
      return id
    }
    const first = booked(1, event)
    expect(await enrichAgendaWithMeetingExtraction(settings, heldOn(event.start, 'a.md'), { event: first })).toEqual({
      linked: true
    })
    const second = booked(2, { ...secret, sensitivity: 'private' })
    expect(await enrichAgendaWithMeetingExtraction(settings, heldOn(secret.start, 'b.md'), { event: second })).toEqual({
      linked: false
    })
    const third = booked(3, { ...secret, subject: 'Layoffs' })
    await enrichAgendaWithMeetingExtraction(settings, leftOut('confidential', 'c.md'), { event: third })
    expect(tied()).toEqual([['2026-11-18', 'a.md', ['Pricing']]])
    expect(readAgendaMemory(settings).length).toBe(1)
    expect(readFileSync(join(brainDir(settings), AGENDA_MEMORY_FILE), 'utf8')).not.toContain('Layoffs')
    // The calendar was read after the recording began, and the event is private now: it does not come back.
    const madePrivate = only([{ ...event, sensitivity: 'private' }])
    await syncAgendaMemoryIfDue(settings, async () => madePrivate, { force: true, nowMs })
    expect(await enrichAgendaWithMeetingExtraction(settings, heldOn(event.start, 'a.md'), { event: first })).toEqual({
      linked: false
    })
    expect(readAgendaMemory(settings)).toEqual([])
    clearRecordingInvites()
  })

  it.each([
    ['failed', null, true],
    ['found nothing', [], false]
  ])('asks the recording for its event when a later look at the calendar %s', async (_look, answer, linked) => {
    const [event] = weekly('2026-11-18T15:00:00Z')
    const id = agendaEventId(event)
    pinRecordingInvite(1, { operatorName: null, attendees: [], subject: event.subject, event: { id, data: event } })
    await syncAgendaMemoryIfDue(settings, async () => answer && only(answer), { force: true, nowMs })
    expect(await enrichAgendaWithMeetingExtraction(settings, heldOn(event.start, 'a.md'), { event: id })).toEqual({
      linked
    })
    clearRecordingInvites()
  })

  it.each([
    ['another week', '2026-11-04_1002-weekly-sync.md', false],
    ['earlier that day', '2026-11-25_0954-quick-call.md', false],
    ['later that day', '2026-11-25_1100-quick-call.md', false],
    ['just before', '2026-11-25_0955-weekly-sync.md', true],
    ['the event itself', '2026-11-25_1002-weekly-sync.md', true]
  ])('shows what an earlier version tied to an event only when the times agree: %s', async (_when, file, shown) => {
    const zone = process.env.TZ
    process.env.TZ = 'America/Toronto'
    try {
      await recordAgendaEvents(settings, weekly('2026-11-25T15:00:00Z'), { nowMs })
      const path = join(brainDir(settings), AGENDA_MEMORY_FILE)
      const store = JSON.parse(readFileSync(path, 'utf8'))
      const words = { coveredTopics: ['Layoffs'], coveredSummary: 'Layoffs were discussed' }
      Object.assign(store.records[0], { linkedMeetingFile: file, ...words })
      writeFileSync(path, JSON.stringify(store))
      resetAgendaMemoryCacheForTests()
      const ask = (confidential?: ReadonlySet<string>) =>
        queryAgendaMemory(settings, 'sarah.chen@acme.com', { nowMs, confidential })
      expect(ask().map((hit) => hit.line.includes('ayoffs'))).toEqual([shown])
      expect(tied()).toEqual(shown ? [['2026-11-25', file, ['Layoffs']]] : [])
      // Read again, the meeting keeps its event or stays without one.
      const again = { ...heldOn('2026-11-25T15:00:00.000Z', file), topics: ['Layoffs'] }
      expect(await enrichAgendaWithMeetingExtraction(settings, again)).toEqual({ linked: shown })
      // Marked confidential it hides the event, also after its words are gone. Not confidential any more, it is read again.
      expect(ask(new Set([file]))).toEqual([])
      expect(await retractFromAgendaMemory(settings, file, 'confidential')).toBe(1)
      expect(readFileSync(path, 'utf8')).not.toContain('ayoffs')
      expect(ask(new Set([file]))).toEqual([])
      expect(await enrichAgendaWithMeetingExtraction(settings, again)).toEqual({ linked: shown })
      expect(tied()).toEqual(shown ? [['2026-11-25', file, ['Layoffs']]] : [])
      // Deleted, it takes its name with it.
      expect(await retractFromAgendaMemory(settings, file)).toBe(1)
      expect(readFileSync(path, 'utf8')).not.toMatch(/ayoffs|quick-call|weekly-sync/)
      expect(ask().length).toBe(1)
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it('does not show what an earlier version on another computer ties to an event by likeness', async () => {
    const [event] = weekly('2026-11-25T15:00:00Z')
    await recordAgendaEvents(settings, [event], { nowMs })
    await enrichAgendaWithMeetingExtraction(settings, heldOn(event.start, 'booked.md'), { event: agendaEventId(event) })
    const path = join(brainDir(settings), AGENDA_MEMORY_FILE)
    const store = JSON.parse(readFileSync(path, 'utf8'))
    const other = '2026-11-04_1002-weekly-sync.md'
    Object.assign(store.records[0], { linkedMeetingFile: other, coveredTopics: ['Layoffs'], coveredSummary: 'Layoffs' })
    writeFileSync(path, JSON.stringify(store))
    resetAgendaMemoryCacheForTests()
    expect(tied()).toEqual([])
    for (const file of ['booked.md', other])
      expect(readAgendaMemory(settings, { confidential: new Set([file]) })).toEqual([])
    // Read again, the one that was booked as this event stands there.
    await enrichAgendaWithMeetingExtraction(settings, heldOn(event.start, 'booked.md'), { event: agendaEventId(event) })
    expect(tied()).toEqual([['2026-11-25', 'booked.md', ['Pricing']]])
  })

  it('hides the event of a meeting that was confidential before anything was read from it', async () => {
    const [event] = weekly('2026-11-25T15:00:00Z')
    await recordAgendaEvents(settings, [event], { nowMs })
    const began = (minutes: number): string => {
      const at = new Date(event.startMs + minutes * 60_000)
      const two = (n: number): string => String(n).padStart(2, '0')
      const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
      return `${day}_${two(at.getHours())}${two(at.getMinutes())}00-layoffs.md`
    }
    const seen = (file: string): number => readAgendaMemory(settings, { confidential: new Set([file]) }).length
    expect([-6, -5, 0, 59, 60].map((minutes) => seen(began(minutes)))).toEqual([1, 0, 0, 0, 1])
    // A colleague's meeting at that time, or a file with a name of its own, says nothing about this event.
    expect([`team/x/${began(0)}`, 'notes.md'].map(seen)).toEqual([1, 1])
  })

  it.each([
    ['booked as its event', true],
    ['without a booking', false]
  ])('hides a confidential meeting %s in every time zone, and after it was deleted', async (_how, booking) => {
    const zone = process.env.TZ
    const file = '2026-11-25_160200-layoffs.md'
    const events = weekly('2026-11-18T15:00:00Z', '2026-11-25T15:00:00Z', '2026-11-25T21:00:00Z')
    const starts = (confidential?: ReadonlySet<string>): string[] =>
      readAgendaMemory(settings, { confidential }).map((r) => r.startIso.slice(5, 16))
    try {
      process.env.TZ = 'Europe/Paris'
      await recordAgendaEvents(settings, events, { nowMs })
      const event = booking ? agendaEventId(events[1]) : undefined
      await enrichAgendaWithMeetingExtraction(settings, leftOut('confidential', file), { event })
      expect(starts()).toEqual(['11-25T21:00', '11-18T15:00'])
      process.env.TZ = 'America/Toronto'
      // Read again there, and the calendar too. The event that ran there at that hour is another one.
      await enrichAgendaWithMeetingExtraction(settings, leftOut('confidential', file), { event })
      await recordAgendaEvents(settings, events, { nowMs })
      expect(starts(new Set([file]))).toEqual(['11-25T21:00', '11-18T15:00'])
      expect(queryAgendaMemory(settings, 'sarah.chen@acme.com', { nowMs })[0].line).toContain('(2x)')
      await retractFromAgendaMemory(settings, file)
      expect(starts()).toEqual(['11-25T21:00', '11-18T15:00'])
      // Not confidential any more, it is read again and shows its event.
      await enrichAgendaWithMeetingExtraction(settings, heldOn(events[1].start, file), { event })
      expect(starts()).toEqual(['11-25T21:00', '11-25T15:00', '11-18T15:00'])
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it('goes by the moment a confidential meeting says it began, not by the clock in the name of its file', async () => {
    const zone = process.env.TZ
    process.env.TZ = 'America/Toronto'
    try {
      const events = weekly('2026-11-18T15:00:00Z', '2026-11-25T15:00:00Z', '2026-11-25T21:00:00Z')
      await recordAgendaEvents(settings, events, { nowMs })
      // Recorded in Paris at two past four, and read for the first time in Toronto.
      const file = '2026-11-25_160200-layoffs.md'
      const said = '---\ntype: meeting-transcript\ndate: 2026-11-25T15:02:00.000Z\nconfidential: true\n---\n'
      await enrichAgendaWithMeetingExtraction(settings, leftOut('confidential', file), savedMeeting(said))
      const shown = readAgendaMemory(settings, { confidential: new Set([file]) })
      expect(shown.map((r) => r.startIso.slice(5, 16))).toEqual(['11-25T21:00', '11-18T15:00'])
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it('hides the event of a confidential meeting under a new title too, and one that ran beside it', async () => {
    const [event] = weekly('2026-11-25T15:00:00Z')
    const titles = (): string[] => readAgendaMemory(settings).map((r) => r.subject)
    await recordAgendaEvents(settings, [event], { nowMs })
    const saved = { event: agendaEventId(event), began: event.startMs + 120_000, confidential: true }
    await enrichAgendaWithMeetingExtraction(settings, leftOut('confidential', 'layoffs.md'), saved)
    await retractFromAgendaMemory(settings, 'layoffs.md')
    const renamed = { ...event, subject: 'Restructuring' }
    const beside = { ...event, subject: 'Town hall', startMs: event.startMs - 1_800_000 }
    const next = { ...event, subject: 'Pricing', startMs: event.endMs, endMs: event.endMs + 1_800_000 }
    await recordAgendaEvents(settings, [renamed, beside, next], { nowMs })
    expect(titles()).toEqual(['Pricing'])
    await forgetPersonFromAgendaMemory(settings, ['Omar Lindqvist'])
    expect(await keepOnlyTheCalendar(settings)).toBe(true)
    expect(titles()).toEqual(['Pricing'])
    // The file gives no answer: nothing changes. The flag is taken off: the events are there again.
    await noteFromFiles(settings, ['layoffs.md'])
    expect(titles()).toEqual(['Pricing'])
    writeFileSync(join(tmp, 'layoffs.md'), '---\ntype: meeting-transcript\nconfidential: false\n---\n')
    await noteFromFiles(settings, ['layoffs.md'])
    expect(titles()).toEqual(['Pricing', 'Weekly sync', 'Restructuring', 'Town hall'])
  })

  it('writes down which meeting is confidential while the company has the brain switched off, and nothing else', async () => {
    const events = weekly('2026-11-18T15:00:00Z', '2026-11-25T15:00:00Z')
    await recordAgendaEvents(settings, events, { nowMs })
    const path = join(brainDir(settings), AGENDA_MEMORY_FILE)
    const before = readFileSync(path, 'utf8')
    const [first, second] = events.map(agendaEventId)
    await enrichAgendaWithMeetingExtraction(settings, leftOut('brain_disabled', 'a.md'), { event: first })
    expect(readFileSync(path, 'utf8')).toBe(before)
    const secret = { event: second, confidential: true }
    await enrichAgendaWithMeetingExtraction(settings, leftOut('brain_disabled', 'b.md'), secret)
    expect(readAgendaMemory(settings).map((r) => r.date)).toEqual(['2026-11-18'])
  })

  it('knows of a recording it did not store, and shows no words with its event', async () => {
    const [event] = weekly('2026-11-25T15:00:00Z')
    await recordAgendaEvents(settings, [event], { nowMs })
    const booked = agendaEventId(event)
    await enrichAgendaWithMeetingExtraction(settings, heldOn(event.start, 'booked.md'), { event: booked })
    await enrichAgendaWithMeetingExtraction(settings, leftOut('employment_excluded', 'interview.md'), { event: booked })
    expect(tied()).toEqual([])
    expect(readAgendaMemory(settings)[0].recordings).toEqual(['booked.md', 'interview.md'].map(recordingMark))
    const theirs = { ...leftOut('confidential', 'team/x/a.md'), source_team: 'Sales' }
    await enrichAgendaWithMeetingExtraction(settings, theirs, { event: booked })
    expect(readAgendaMemory(settings).length).toBe(1)
  })

  it('keeps the calendar and who was forgotten through a rebuild, and nothing a meeting said', async () => {
    const events = weekly('2026-11-18T15:00:00Z', '2026-11-25T15:00:00Z').map((event) => ({
      ...event,
      attendees: [...event.attendees, { name: 'Omar Lindqvist', email: 'omar@acme.com', type: 'required' as const }]
    }))
    await recordAgendaEvents(settings, events, { nowMs })
    const booked = agendaEventId(events[0])
    await enrichAgendaWithMeetingExtraction(settings, heldOn(events[0].start, 'layoffs.md'), { event: booked })
    await forgetPersonFromAgendaMemory(settings, ['Omar Lindqvist'])
    expect(await keepOnlyTheCalendar(settings)).toBe(true)
    expect(purgeBrain(settings, { mode: 'rebuild', preserveCorrections: true }).ok).toBe(true)
    const path = join(brainDir(settings), AGENDA_MEMORY_FILE)
    expect(readFileSync(path, 'utf8')).not.toMatch(/Pricing|layoffs/)
    expect(readAgendaMemory(settings).map((r) => r.date)).toEqual(['2026-11-25', '2026-11-18'])
    expect(readAgendaMemory(settings, { confidential: new Set(['layoffs.md']) }).map((r) => r.date)).toEqual([
      '2026-11-25'
    ])
    await recordAgendaEvents(settings, events, { nowMs })
    expect(queryAgendaMemory(settings, 'Omar Lindqvist', { nowMs })).toEqual([])
    await enrichAgendaWithMeetingExtraction(settings, heldOn(events[0].start, 'layoffs.md'), { event: booked })
    expect(tied()).toEqual([['2026-11-18', 'layoffs.md', ['Pricing']]])
    // A damaged file is started again. "Delete all" leaves none.
    writeFileSync(path, '{ damaged')
    resetAgendaMemoryCacheForTests()
    expect(await recordAgendaEvents(settings, events, { nowMs })).toEqual({ saved: 0, total: 0 })
    expect(await keepOnlyTheCalendar(settings)).toBe(true)
    expect((await recordAgendaEvents(settings, events, { nowMs })).total).toBe(2)
    expect(purgeBrain(settings, { mode: 'erase' }).ok).toBe(true)
    expect(existsSync(path)).toBe(false)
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

  it('does not bring a forgotten name back with the title of an event', async () => {
    const at = (hour: number, subject: string): CalendarEventWithAttendees => ({
      subject,
      startMs: Date.parse('2026-11-10T00:00:00Z') + hour * 3_600_000,
      endMs: Date.parse('2026-11-10T00:30:00Z') + hour * 3_600_000,
      allDay: false,
      attendees: [{ name: 'Alex Martin', email: 'alex@nova.io' }]
    })
    const known = [at(9, 'Offer for Claire Moreau'), at(10, 'Nova pricing')]
    await recordAgendaEvents(settings, known, { nowMs })
    const long = 'Ana Rita da Costa de Lima e Sousa'
    await forgetPersonFromAgendaMemory(settings, ['Claire Moreau', 'claire-moreau', 'cmoreau@nova.io', long])
    const added = [
      at(11, 'Lunch: CLAIRE MOREAU, Alex'),
      at(12, 'Fwd <cmoreau@nova.io>.'),
      at(13, `Offer for ${long}`),
      { ...at(14, 'Claire on pricing'), attendees: [{ email: 'claire.moreau@new.example' }, { email: 'alex@nova.io' }] }
    ]
    for (const _again of [1, 2]) await recordAgendaEvents(settings, [...known, ...added], { nowMs })
    expect(readAgendaMemory(settings).map((r) => r.subject)).toEqual([
      'Claire on pricing',
      'Past meeting',
      'Past meeting',
      'Past meeting',
      'Nova pricing',
      'Past meeting'
    ])
    expect(readAgendaMemory(settings)[0].attendees.map((a) => a.email)).toEqual(['alex@nova.io'])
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
      return only([
        {
          subject: 'Weekly Sync',
          startMs: nowMs - 3_600_000,
          endMs: nowMs - 1_800_000,
          allDay: false,
          attendees: [{ name: 'Jane Doe', email: 'jane@acme.com' }]
        }
      ])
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
