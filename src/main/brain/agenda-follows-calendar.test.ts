/** The calendar memory follows the calendar: from Microsoft's answer to what Ask and the coach can read. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MeetingExtractionSchema } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { calendarPastHistoryForBrain } from '../calendar'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { agendaEventId } from './agenda-match'
import {
  enrichAgendaWithMeetingExtraction,
  readAgendaMemory,
  resetAgendaMemoryCacheForTests,
  syncAgendaMemoryIfDue
} from './agenda-memory'

vi.mock('electron')
vi.mock('../auth', async (original) => ({
  ...(await original<typeof import('../auth')>()),
  getGraphToken: async () => 'graph-token'
}))

const NOW = Date.parse('2026-12-01T18:00:00Z')

let folder: string
let s: Settings

/** An event in the form Microsoft gives it. */
const event = (subject: string, day: string, more: object = {}) => ({
  subject,
  start: { dateTime: `${day}T15:00:00.0000000`, timeZone: 'UTC' },
  end: { dateTime: `${day}T16:00:00.0000000`, timeZone: 'UTC' },
  attendees: [{ type: 'required', emailAddress: { name: 'Dana Whitfield', address: 'dana@northwind.example' } }],
  ...more
})
const pricing = event('Pricing', '2026-11-25')
const kickOff = event('Kick-off', '2026-11-20')

/** One look at the calendar, and what the memory holds after it, the newest first. */
async function look(body: object, { ok = true, now = NOW } = {}): Promise<string[]> {
  vi.stubGlobal('fetch', async () => ({ ok, status: ok ? 200 : 503, json: async () => body }))
  await syncAgendaMemoryIfDue(s, () => calendarPastHistoryForBrain(now), { force: true, nowMs: now })
  return readAgendaMemory(s).map((r) => `${r.date} ${r.subject}`)
}

/** The meeting of that day was recorded as this event. */
async function record(subject: string, day: string): Promise<void> {
  const x = MeetingExtractionSchema.parse({ title24: subject, topics: ['Discount'] })
  Object.assign(x, { source_file: `${day}_1000-${subject}.md`, date: `${day}T15:02:00.000Z` })
  const booked = agendaEventId({ subject, startMs: Date.parse(`${day}T15:00:00Z`) })
  expect(await enrichAgendaWithMeetingExtraction(s, x, { event: booked })).toEqual({ linked: true })
}

beforeEach(async () => {
  useStorageForTests()
  resetAgendaMemoryCacheForTests()
  folder = mkdtempSync(join(tmpdir(), 'agenda-follows-'))
  s = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  expect(await look({ value: [pricing, kickOff] })).toEqual(['2026-11-25 Pricing', '2026-11-20 Kick-off'])
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetAgendaMemoryCacheForTests()
  useStorageForTests()
  rmSync(folder, { recursive: true, force: true })
})

it.each([
  ['called off', [], []],
  ['moved', [event('Pricing', '2026-11-30')], ['2026-11-30 Pricing']],
  ['renamed', [event('Pricing and scope', '2026-11-25')], ['2026-11-25 Pricing and scope']],
  ['cancelled', [event('Pricing', '2026-11-25', { isCancelled: true })], []],
  ['cancelled, with the title Outlook gives it', [event('Canceled: Pricing', '2026-11-25', { isCancelled: true })], []],
  ['declined', [event('Pricing', '2026-11-25', { responseStatus: { response: 'declined' } })], []],
  ['made private', [event('Pricing', '2026-11-25', { sensitivity: 'private' })], []]
])('an event that was %s since does not stand there as if it had taken place', async (_what, now, shown) => {
  expect(await look({ value: [...now, kickOff] })).toEqual([...shown, '2026-11-20 Kick-off'])
})

it('keeps an event that was recorded, until it is private', async () => {
  await record('Pricing', '2026-11-25')
  expect(await look({ value: [kickOff] })).toEqual(['2026-11-25 Pricing', '2026-11-20 Kick-off'])
  expect(readAgendaMemory(s)[0].coveredTopics).toEqual(['Discount'])
  const madePrivate = event('Pricing', '2026-11-25', { sensitivity: 'confidential' })
  expect(await look({ value: [madePrivate, kickOff] })).toEqual(['2026-11-20 Kick-off'])
})

it('keeps what lies before the time the answer covers', async () => {
  // There are more events than one answer takes, so it says nothing about the days before its oldest one.
  const more = { '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendarView?$skip=1' }
  expect(await look({ value: [pricing], ...more })).toEqual(['2026-11-25 Pricing', '2026-11-20 Kick-off'])
  const full = Array.from({ length: 150 }, (_, i) => event(`Meeting ${i}`, '2026-11-24'))
  const after = await look({ value: full })
  expect(after).toHaveLength(151)
  expect(after).toContain('2026-11-20 Kick-off')
  // Three months later the look back begins after both.
  expect(await look({ value: [event('Review', '2027-03-01')] }, { now: Date.parse('2027-03-02T18:00:00Z') })).toContain(
    '2026-11-20 Kick-off'
  )
})

it.each([
  ['has no events', { value: [] }, true],
  ['has no list', { error: 'mailbox is being moved' }, true],
  ['is a refusal', {}, false]
])('changes nothing when the answer %s', async (_what, body, ok) => {
  expect(await look(body, { ok })).toEqual(['2026-11-25 Pricing', '2026-11-20 Kick-off'])
})

it('keeps the event, and what was said in it, beside its cancelled copy', async () => {
  await record('Pricing', '2026-11-25')
  const copy = event('Pricing', '2026-11-25', { isCancelled: true })
  expect(await look({ value: [copy, pricing, kickOff] })).toEqual(['2026-11-25 Pricing', '2026-11-20 Kick-off'])
  expect(readAgendaMemory(s)[0].coveredTopics).toEqual(['Discount'])
})
