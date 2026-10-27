import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { isMeetingKey, meetingKeyFromICalUId, meetingKeyFromJoinUrl, resolveIntentKeys } from './meeting-key'

function expectedKey(provider: string, canonicalId: string): string {
  return 'm1:' + createHash('sha256').update(`cap41/v1|${provider}|${canonicalId}`).digest('base64url')
}

async function keyOf(url: string): Promise<string> {
  const r = await meetingKeyFromJoinUrl(url)
  if (!r.ok) throw new Error(`expected a key, got ${r.reason}`)
  return r.meetingKey
}

describe('meetingKeyFromJoinUrl', () => {
  it('matches the spec formula exactly (SHA-256, base64url, m1: prefix)', async () => {
    const r = await meetingKeyFromJoinUrl('https://meet.google.com/abc-defg-hij')
    expect(r).toEqual({
      ok: true,
      provider: 'meet',
      canonicalId: 'meet:abc-defg-hij',
      meetingKey: expectedKey('meet', 'meet:abc-defg-hij')
    })
    expect(isMeetingKey(r.ok && r.meetingKey)).toBe(true)
  })

  it('Meet: case, query, fragment, authuser and trailing slash all give one key', async () => {
    const base = await keyOf('https://meet.google.com/abc-defg-hij')
    for (const v of [
      'https://MEET.google.com/ABC-DEFG-HIJ',
      'https://meet.google.com/abc-defg-hij?authuser=2',
      'https://meet.google.com/abc-defg-hij?authuser=0&hs=122#frag',
      'https://meet.google.com/abc-defg-hij/',
      'https://meet.google.com./abc-defg-hij',
      '  https://meet.google.com/abc-defg-hij  '
    ]) {
      expect(await keyOf(v)).toBe(base)
    }
    expect(await keyOf('https://meet.google.com/abc-defg-hik')).not.toBe(base)
  })

  it('refuses plaintext http: links (CAP41-H1 S5): a passcode never travels or is joined over http', async () => {
    for (const v of [
      'http://meet.google.com/abc-defg-hij',
      'http://meet.google.com./abc-defg-hij',
      'HTTP://meet.google.com/abc-defg-hij?pwd=x'
    ]) {
      expect(await meetingKeyFromJoinUrl(v)).toEqual({ ok: false, reason: 'invalid_url' })
    }
  })

  it('Meet refuses lobby pages and malformed codes', async () => {
    for (const v of [
      'https://meet.google.com/',
      'https://meet.google.com/landing',
      'https://meet.google.com/abcdefghij',
      'https://meet.google.com/abc-defg-hij/extra'
    ]) {
      expect(await meetingKeyFromJoinUrl(v)).toEqual({ ok: false, reason: 'invalid_id' })
    }
  })

  it('Zoom: /j /w /s, regional hosts, passcode and query do not change the key', async () => {
    const id = '85012345678'
    const base = await keyOf(`https://zoom.us/j/${id}`)
    for (const v of [
      `https://us02web.zoom.us/j/${id}?pwd=Synthetic0Pass`,
      `https://us06web.zoom.us/w/${id}`,
      `https://eu01.zoom.us/s/${id}#success`,
      `https://ACME.zoom.us/j/${id}?pwd=another&uname=Ada%20Example`,
      `https://zoom.us/J/${id}/`
    ]) {
      expect(await keyOf(v)).toBe(base)
    }
    expect((await meetingKeyFromJoinUrl(`https://zoom.us/j/${id}`)).ok && base).toBe(expectedKey('zoom', `zoom:${id}`))
  })

  it('Zoom refuses look-alike hosts and bad ids', async () => {
    expect(await meetingKeyFromJoinUrl('https://evilzoom.us/j/85012345678')).toEqual({
      ok: false,
      reason: 'unsupported_host'
    })
    expect(await meetingKeyFromJoinUrl('https://zoom.us.example.test/j/85012345678')).toEqual({
      ok: false,
      reason: 'unsupported_host'
    })
    expect(await meetingKeyFromJoinUrl('https://zoom.us/j/abc')).toEqual({ ok: false, reason: 'invalid_id' })
    expect(await meetingKeyFromJoinUrl('https://zoom.us/profile/85012345678')).toEqual({
      ok: false,
      reason: 'invalid_id'
    })
  })

  it('Teams meetup-join: encoded and double-encoded thread ids give one key; trailing path and query ignored', async () => {
    const thread = '19:meeting_Synthetic0Thread0Id0abc@thread.v2'
    const enc = encodeURIComponent(thread)
    const base = await keyOf(`https://teams.microsoft.com/l/meetup-join/${enc}/1700000000000?context=%7b%7d`)
    expect(base).toBe(expectedKey('teams', `teams:${thread}`))
    expect(await keyOf(`https://teams.microsoft.com/l/meetup-join/${thread}/0`)).toBe(base)
    expect(await keyOf(`https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(enc)}/0?p=x`)).toBe(base)
    expect(await keyOf(`https://TEAMS.microsoft.com/L/Meetup-Join/${enc}`)).toBe(base)
  })

  it('Teams /meet/<id>?p= form ignores the passcode and differs from the meetup-join family', async () => {
    const a = await keyOf('https://teams.microsoft.com/meet/9876543210123?p=SyntheticPass')
    const b = await keyOf('https://teams.live.com/meet/9876543210123?p=OtherPass#x')
    expect(a).toBe(b)
    expect(a).toBe(expectedKey('teams', 'teamsmeet:9876543210123'))
    const r = await meetingKeyFromJoinUrl('https://teams.microsoft.com/meet/9876543210123?p=SyntheticPass')
    expect(r.ok && r.canonicalId).toBe('teamsmeet:9876543210123')
  })

  it('refuses unknown hosts, bad schemes, credentials in the URL and garbage', async () => {
    expect(await meetingKeyFromJoinUrl('https://example.test/j/85012345678')).toEqual({
      ok: false,
      reason: 'unsupported_host'
    })
    expect(await meetingKeyFromJoinUrl('https://webex.com/meet/ada')).toEqual({ ok: false, reason: 'unsupported_host' })
    for (const v of ['', 'not a url', 'ftp://meet.google.com/abc-defg-hij', 'javascript:alert(1)', 'https://']) {
      expect(await meetingKeyFromJoinUrl(v)).toEqual({ ok: false, reason: 'invalid_url' })
    }
    expect(await meetingKeyFromJoinUrl('https://user:pw@meet.google.com/abc-defg-hij')).toEqual({
      ok: false,
      reason: 'invalid_url'
    })
    expect(await meetingKeyFromJoinUrl('x'.repeat(5000))).toEqual({ ok: false, reason: 'invalid_url' })
    expect(await meetingKeyFromJoinUrl(undefined as unknown as string)).toEqual({ ok: false, reason: 'invalid_url' })
  })

  it('never leaks the URL or passcode in a result', async () => {
    const secretUrl = 'https://us02web.zoom.us/j/85012345678?pwd=SyntheticSecretPass'
    const ok = JSON.stringify(await meetingKeyFromJoinUrl(secretUrl))
    expect(ok).not.toContain('SyntheticSecretPass')
    expect(ok).not.toContain('pwd')
    expect(ok).not.toContain('us02web')
    const bad = JSON.stringify(await meetingKeyFromJoinUrl('https://example.test/path?pwd=SyntheticSecretPass'))
    expect(bad).not.toContain('SyntheticSecretPass')
    expect(bad).not.toContain('example.test')
  })
})

describe('meetingKeyFromICalUId', () => {
  it('lower-cases and trims, so both calendars land on one key', async () => {
    const a = await meetingKeyFromICalUId('040000008200E00074C5B7101A82E00800000000ABCD')
    const b = await meetingKeyFromICalUId('  040000008200e00074c5b7101a82e00800000000abcd ')
    expect(a.ok && b.ok && a.meetingKey === b.meetingKey).toBe(true)
    expect(a.ok && a.canonicalId).toBe('ical:040000008200e00074c5b7101a82e00800000000abcd')
    expect(a.ok && a.meetingKey).toBe(expectedKey('ical', 'ical:040000008200e00074c5b7101a82e00800000000abcd'))
  })

  it('recurring instances are distinct meetings and normalise their start to UTC', async () => {
    const uid = 'series-uid-1@example.test'
    const series = await meetingKeyFromICalUId(uid)
    const mon = await meetingKeyFromICalUId(uid, '2026-11-02T09:00:00Z')
    const monOffset = await meetingKeyFromICalUId(uid, '2026-11-02T10:00:00+01:00')
    const monEpoch = await meetingKeyFromICalUId(uid, Date.UTC(2026, 10, 2, 9, 0, 0))
    const monDate = await meetingKeyFromICalUId(uid, new Date('2026-11-02T09:00:00.000Z'))
    const tue = await meetingKeyFromICalUId(uid, '2026-11-03T09:00:00Z')
    const k = (r: Awaited<ReturnType<typeof meetingKeyFromICalUId>>) => (r.ok ? r.meetingKey : 'FAIL')
    expect(k(mon)).toBe(k(monOffset))
    expect(k(mon)).toBe(k(monEpoch))
    expect(k(mon)).toBe(k(monDate))
    expect(new Set([k(series), k(mon), k(tue)]).size).toBe(3)
    expect(mon.ok && mon.canonicalId).toBe(`ical:${uid}|2026-11-02T09:00:00.000Z`)
  })

  it('refuses garbage', async () => {
    for (const v of ['', '   ', 'a|b', 'a\nb', 'x'.repeat(600), undefined as unknown as string]) {
      expect(await meetingKeyFromICalUId(v)).toEqual({ ok: false, reason: 'invalid_ical_uid' })
    }
    expect(await meetingKeyFromICalUId('uid@example.test', 'not a date')).toEqual({
      ok: false,
      reason: 'invalid_instance_start'
    })
  })
})

describe('resolveIntentKeys', () => {
  it('prefers the calendar key and keeps the URL key as alias', async () => {
    const r = await resolveIntentKeys({
      joinUrl: 'https://meet.google.com/abc-defg-hij',
      iCalUId: 'uid-1@example.test'
    })
    const ical = await meetingKeyFromICalUId('uid-1@example.test')
    const url = await meetingKeyFromJoinUrl('https://meet.google.com/abc-defg-hij')
    expect(r).toEqual({
      ok: true,
      meetingKey: ical.ok ? ical.meetingKey : '',
      aliasKey: url.ok ? url.meetingKey : '',
      provider: 'meet'
    })
  })

  it('URL only, calendar only, nothing, and bad parts', async () => {
    const urlOnly = await resolveIntentKeys({ joinUrl: 'https://zoom.us/j/85012345678' })
    expect(urlOnly.ok && urlOnly.aliasKey).toBeNull()
    expect(urlOnly.ok && urlOnly.provider).toBe('zoom')
    const icalOnly = await resolveIntentKeys({ iCalUId: 'uid-2@example.test' })
    expect(icalOnly.ok && icalOnly.provider).toBeNull()
    expect(await resolveIntentKeys({})).toEqual({ ok: false, reason: 'no_identity' })
    expect(await resolveIntentKeys({ joinUrl: 'https://example.test/x', iCalUId: 'uid' })).toEqual({
      ok: false,
      reason: 'unsupported_host'
    })
  })
})

describe('isMeetingKey', () => {
  it('accepts only the m1 shape', () => {
    expect(isMeetingKey('m1:' + 'A'.repeat(43))).toBe(true)
    expect(isMeetingKey('m1:short')).toBe(false)
    expect(isMeetingKey('m2:' + 'A'.repeat(43))).toBe(false)
    expect(isMeetingKey(42)).toBe(false)
  })
})
