import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'

const m = vi.hoisted(() => ({
  text: '' as string,
  encrypted: false,
  readOk: true,
  writes: [] as Array<{ path: string; text: string; encrypted: boolean }>,
  writeFails: false
}))
vi.mock('../../recall', () => ({
  readMeetingText: async () =>
    m.readOk ? { ok: true, text: m.text, encrypted: m.encrypted } : { ok: false, error: 'Meeting file not found.' },
  serialisedByMeeting: <A extends unknown[], R>(_f: unknown, write: (s: Settings, ...a: A) => Promise<R>) => write
}))
vi.mock('../../transcripts', () => ({
  resolveMeetingsFolder: () => '/meetings',
  writeSaved: async (path: string, text: string, encrypted: boolean) => {
    if (m.writeFails) throw new Error('disk')
    m.writes.push({ path, text, encrypted })
  }
}))

import { readMeetingFields } from './meeting-document'
import { setMeetingCallType } from './call-type-label'

const s = {} as Settings
const DOC =
  '---\ntype: meeting-transcript\ntitle: "Call"\nmode: "sales"\n---\n\n# Call\n\n## Full transcript\n\nhello\n'

beforeEach(() => {
  m.text = DOC
  m.encrypted = false
  m.readOk = true
  m.writes = []
  m.writeFails = false
})

describe('setMeetingCallType', () => {
  it('writes the mode the label maps to, and leaves a matching mode in place', async () => {
    expect(await setMeetingCallType(s, 'a.md', 'recruiting/screening')).toEqual({ ok: true })
    expect(readMeetingFields(m.writes[0].text).mode).toBe('interview')
    expect(readMeetingFields(m.writes[0].text).call_type).toBe('recruiting/screening')
    m.writes = []
    m.text = DOC
    expect(await setMeetingCallType(s, 'a.md', 'sales/negotiation')).toEqual({ ok: true })
    expect(readMeetingFields(m.writes[0].text).mode).toBe('sales')
    expect(m.writes[0].text.replace(/call_type: .*\n/, '')).toBe(DOC)
  })

  it('writes a call_type frontmatter line and leaves the rest of the file alone', async () => {
    expect(await setMeetingCallType(s, '2026-10-01_1000-call.md', 'Sales/Negotiation')).toEqual({ ok: true })
    const { text, path } = m.writes[0]
    expect(path).toBe(join('/meetings', '2026-10-01_1000-call.md'))
    expect(readMeetingFields(text).call_type).toBe('sales/negotiation')
    expect(text.replace(/call_type: .*\n/, '')).toBe(DOC)
  })

  it('replaces an earlier label instead of stacking a second one', async () => {
    m.text = DOC.replace('mode: "sales"', 'mode: "sales"\ncall_type: recruiting')
    await setMeetingCallType(s, 'a.md', 'internal')
    expect(m.writes[0].text.match(/^call_type:/gm)).toHaveLength(1)
    expect(readMeetingFields(m.writes[0].text).call_type).toBe('internal')
  })

  it('preserves encryption exactly as found', async () => {
    m.encrypted = true
    await setMeetingCallType(s, 'a.md', 'personal')
    expect(m.writes[0].encrypted).toBe(true)
  })

  it('writes nothing when the label is already saved', async () => {
    m.text = DOC.replace('mode: "sales"', 'mode: "sales"\ncall_type: sales')
    expect(await setMeetingCallType(s, 'a.md', 'sales')).toEqual({ ok: true })
    expect(m.writes).toHaveLength(0)
  })

  it('refuses an unknown label, a bad file name and a non-meeting file; reports a failed write', async () => {
    expect(await setMeetingCallType(s, 'a.md', 'unknown')).toMatchObject({ ok: false })
    expect(await setMeetingCallType(s, 'a.md', 'sales\ninjected: 1')).toMatchObject({ ok: false })
    expect(await setMeetingCallType(s, '../escape.txt', 'sales')).toMatchObject({ ok: false })
    expect(await setMeetingCallType(s, 'index.md', 'sales')).toMatchObject({ ok: false })
    // A traversal attempt is reduced to its basename inside the meetings folder, never written outside it.
    await setMeetingCallType(s, '../../outside/a.md', 'sales')
    expect(m.writes.at(-1)?.path).toBe(join('/meetings', 'a.md'))
    m.writes = []
    m.text = 'no frontmatter'
    expect(await setMeetingCallType(s, 'a.md', 'sales')).toMatchObject({ ok: false })
    m.text = DOC
    m.writeFails = true
    expect(await setMeetingCallType(s, 'a.md', 'sales')).toEqual({ ok: false, error: 'Could not save the call type.' })
    m.readOk = false
    expect(await setMeetingCallType(s, 'a.md', 'sales')).toMatchObject({ ok: false })
    expect(m.writes).toHaveLength(0)
  })
})
