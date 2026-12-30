/** The calendar memory follows the calendar: from Microsoft's answer to what Ask and the coach can read. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MeetingExtractionSchema } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { calendarPastHistoryForBrain } from '../calendar'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { clearRecordingInvites, pinRecordingInvite } from '../recording-invite'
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

/** A recording of that day starts, and is booked as this event. */
function start(subject: string, day: string): void {
  const [startMs, endMs] = ['15:00', '16:00'].map((time) => Date.parse(`${day}T${time}:00Z`))
  const data = { subject, startMs, endMs, allDay: false, attendees: [] }
  const booked = { id: agendaEventId(data), data }
  pinRecordingInvite(startMs + 120_000, { operatorName: null, attendees: [], subject, event: booked })
}

/** The meeting of that day, which was recorded as this event, is read. */
async function read(subject: string, day: string): Promise<{ linked: boolean }> {
  const x = MeetingExtractionSchema.parse({ title24: subject, topics: ['Discount'] })
  Object.assign(x, { source_file: `${day}_1000-${subject}.md`, date: `${day}T15:02:00.000Z` })
  const booked = agendaEventId({ subject, startMs: Date.parse(`${day}T15:00:00Z`) })
  return enrichAgendaWithMeetingExtraction(s, x, { event: booked })
}
const record = async (subject: string, day: string): Promise<void> =>
  expect(await read(subject, day)).toEqual({ linked: true })

beforeEach(async () => {
  useStorageForTests()
  resetAgendaMemoryCacheForTests()
  folder = mkdtempSync(join(tmpdir(), 'agenda-follows-'))
  s = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  expect(await look({ value: [pricing, kickOff] })).toEqual(['2026-11-25 Pricing', '2026-11-20 Kick-off'])
})

afterEach(() => {
  vi.unstubAllGlobals()
  clearRecordingInvites()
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

it.each([
  ['cancelled', { isCancelled: true }],
  ['declined', { responseStatus: { response: 'declined' } }]
])('keeps an event that was recorded when it is %s afterwards', async (_what, now) => {
  await record('Pricing', '2026-11-25')
  const shown = await look({ value: [event('Pricing', '2026-11-25', now), kickOff] })
  expect(shown).toEqual(['2026-11-25 Pricing', '2026-11-20 Kick-off'])
  expect(readAgendaMemory(s)[0].coveredTopics).toEqual(['Discount'])
})

it.each([
  ['gone', []],
  ['cancelled', [event('Pricing', '2026-11-25', { isCancelled: true })]]
])('knows a recording from its start on: its event is %s before the meeting is read', async (_what, now) => {
  start('Pricing', '2026-11-25')
  expect(await look({ value: [...now, kickOff] })).toEqual(['2026-11-25 Pricing', '2026-11-20 Kick-off'])
  await record('Pricing', '2026-11-25')
  expect(readAgendaMemory(s)[0].coveredTopics).toEqual(['Discount'])
})

it('knows an event from its recording when it was called off before the calendar was read', async () => {
  start('Scope', '2026-11-26')
  expect(await look({ value: [pricing, kickOff] })).not.toContain('2026-11-26 Scope')
  await record('Scope', '2026-11-26')
  expect(readAgendaMemory(s).map((r) => r.subject)).toEqual(['Scope', 'Pricing', 'Kick-off'])
})

it.each(['Pricing', 'Scope'])('does not bring back a private event when its recording is read: %s', async (subject) => {
  start(subject, '2026-11-25')
  const madePrivate = event(subject, '2026-11-25', { sensitivity: 'private' })
  expect(await look({ value: [madePrivate, kickOff] })).toEqual(['2026-11-20 Kick-off'])
  // A later look that does not reach back to it does not open it again.
  expect(await look({ value: [kickOff] })).toEqual(['2026-11-20 Kick-off'])
  expect(await read(subject, '2026-11-25')).toEqual({ linked: false })
  expect(readAgendaMemory(s).map((r) => r.subject)).toEqual(['Kick-off'])
})

it('keeps nothing of a private event on an open one of that name and minute', async () => {
  await record('Pricing', '2026-11-25')
  const open = event('Pricing', '2026-11-25', { attendees: [] })
  const madePrivate = event('Pricing', '2026-11-25', { sensitivity: 'private' })
  expect(await look({ value: [open, madePrivate, kickOff] })).toEqual(['2026-11-25 Pricing', '2026-11-20 Kick-off'])
  expect(readAgendaMemory(s)[0].attendees).toEqual([])
  // Nobody can tell which of the two was recorded, and the meeting itself is not private.
  expect(readAgendaMemory(s)[0].coveredTopics).toEqual(['Discount'])
})

it('has the invitation as it is now, with what was said in the meeting', async () => {
  await look({ value: [event('Pricing', '2026-11-25', { location: { displayName: 'Room 4' } }), kickOff] })
  await record('Pricing', '2026-11-25')
  const priya = { type: 'required', emailAddress: { name: 'Priya Raman', address: 'priya@fabrikam.example' } }
  await look({ value: [event('Pricing', '2026-11-25', { attendees: [priya] }), kickOff] })
  const [pricingNow] = readAgendaMemory(s)
  expect(pricingNow.attendees.map((a) => a.name)).toEqual(['Priya Raman'])
  expect(pricingNow.domains).toEqual(['fabrikam.example'])
  expect(pricingNow.location).toBeUndefined()
  expect(pricingNow.coveredTopics).toEqual(['Discount'])
})

it('takes the people of two open events with the same name and minute together', async () => {
  const priya = { type: 'required', emailAddress: { name: 'Priya Raman', address: 'priya@fabrikam.example' } }
  await look({ value: [pricing, event('Pricing', '2026-11-25', { attendees: [priya] }), kickOff] })
  expect(readAgendaMemory(s)[0].attendees.map((a) => a.name)).toEqual(['Dana Whitfield', 'Priya Raman'])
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
  const later = { now: Date.parse('2027-03-02T18:00:00Z') }
  expect(await look({ value: [event('Review', '2027-03-01')] }, later)).toContain('2026-11-20 Kick-off')
  // That holds too when the oldest event of a cut answer began long before, and still ran on the first day looked at.
  const leave = event('Leave', '2026-11-10', { end: { dateTime: '2026-12-20T16:00:00.0000000', timeZone: 'UTC' } })
  expect(await look({ value: [leave], ...more }, later)).toContain('2026-11-20 Kick-off')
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
