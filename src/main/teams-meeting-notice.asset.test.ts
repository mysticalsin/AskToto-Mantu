import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('./auth', () => ({ getGraphToken: vi.fn(async () => null) }))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { readModuleSource } from '../test-helpers/module-source'
import { auditLog } from './logger'
import {
  type TeamsNoticeDeps,
  postTeamsRecordingStoppedNotice,
  resetTeamsNoticeMemory,
  tellTeamsMeetingChat
} from './teams-meeting-notice'

const NOW = Date.parse('2026-11-24T10:05:00Z')
const TOLD_FILE = 'teams-notice-told.json'
const THREAD = '19:meeting_abc123@thread.v2'
const NOTICE = 'Métis is recording this call.'
const NOTICE_HTML = '<img src="../hostedContents/1/$value" width="60" height="32" alt="Mantu"> ' + NOTICE
const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const LOGO = join(ROOT, 'build', 'teams-notice-logo.png')
const threadHash = (id: string): string => createHash('sha256').update(id).digest('hex')
const temps: string[] = []
const tempToldDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'teams-notice-'))
  temps.push(dir)
  return dir
}
const CLASSIC_JOIN = `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(THREAD)}/0?context=%7b%7d`
const naive = (iso: string): string => iso.replace(/Z$/, '').replace(/\.000$/, '')
const event = (start: string, end: string, joinUrl?: string, extra: Record<string, unknown> = {}) => ({
  start: { dateTime: naive(start) },
  end: { dateTime: naive(end) },
  onlineMeeting: joinUrl ? { joinUrl } : null,
  subject: 'Weekly review',
  ...extra
})
const ok = (value: unknown) => ({ ok: true, status: 200, json: async () => value }) as unknown as Response
const fail = () => ({ ok: false, status: 403, json: async () => ({}) }) as unknown as Response

interface NoticeBody {
  body: { contentType: string; content: string }
  hostedContents?: Array<{
    '@microsoft.graph.temporaryId': string
    contentBytes: string
    contentType: string
  }>
}

function messageCalls(calls: Array<{ url: string; init?: RequestInit }>): Array<{ url: string; init?: RequestInit }> {
  return calls.filter((call) => call.url.includes('/messages') && (call.init?.method ?? 'GET').toUpperCase() === 'POST')
}

function bodyOf(call: { init?: RequestInit } | undefined): NoticeBody {
  return JSON.parse(String(call?.init?.body)) as NoticeBody
}

function scripted(events: unknown[], statuses: number[]) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const toldDir = tempToldDir()
  let n = 0
  const d: TeamsNoticeDeps = {
    now: () => NOW,
    toldDir,
    callTitles: async () => ['Weekly review | Microsoft Teams'],
    getToken: vi.fn(async () => 'tok'),
    fetch: vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, init })
      if (url.includes('/calendarView')) return ok({ value: events })
      if (url.includes('/messages')) {
        if ((init?.method ?? 'GET').toUpperCase() !== 'POST') return ok({ value: [] })
        const status = statuses[n++] ?? 500
        const success = status >= 200 && status < 300
        return { ok: success, status, json: async () => ({}) } as unknown as Response
      }
      return fail()
    }) as unknown as typeof fetch,
    log: vi.fn()
  }
  return { d, calls, toldDir }
}

function deps(events: unknown[]) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const toldDir = tempToldDir()
  const d = {
    now: () => NOW,
    toldDir,
    callTitles: async () => ['Weekly review | Microsoft Teams'],
    getToken: vi.fn(async () => 'tok'),
    fetch: vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, init })
      if (url.includes('/calendarView')) return ok({ value: events })
      if (url.includes('/messages')) return ok({ id: 'm1' })
      return fail()
    }) as unknown as typeof fetch,
    log: vi.fn()
  } as TeamsNoticeDeps
  return { d, calls, toldDir }
}

afterEach(() => {
  resetTeamsNoticeMemory()
  vi.mocked(auditLog).mockClear()
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
  temps.length = 0
})

describe('Teams notice logo asset', () => {
  it('is a small PNG of the app icon, present for the main bundle and the package', () => {
    const bytes = readFileSync(LOGO)
    expect(bytes.byteLength).toBeGreaterThan(32)
    expect(bytes.byteLength).toBeLessThan(16 * 1024)
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(bytes.toString('ascii', 12, 16)).toBe('IHDR')
    const width = bytes.readUInt32BE(16)
    const height = bytes.readUInt32BE(20)
    expect(width).toBeGreaterThanOrEqual(48)
    expect(width).toBeLessThanOrEqual(160)
    expect(height).toBeGreaterThanOrEqual(32)
    expect(height).toBeLessThanOrEqual(96)
    expect(width).toBeGreaterThan(height)
  })

  it('is listed for the full package and the lean package', () => {
    const builder = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')
    expect(builder).toContain('  - from: build/teams-notice-logo.png\n    to: teams-notice-logo.png\n')
    const stage = readFileSync(join(ROOT, 'scripts', 'prepare-lean-package-stage.mjs'), 'utf8')
    expect(stage).toContain("await copyTree('build/teams-notice-logo.png', 'teams-notice-logo.png')")
    const check = readFileSync(join(ROOT, 'scripts', 'check-lean-package.mjs'), 'utf8')
    expect(check).toContain("['teams-notice-logo.png', 'Teams notice logo']")
  })

  it('the poster reads the logo without a dynamic import and escapes the sentence', () => {
    const main = readModuleSource(HERE, './teams-meeting-notice').text
    const assets = readModuleSource(HERE, './teams-meeting-notice-assets').text
    const shared = readModuleSource(fileURLToPath(new URL('../shared', import.meta.url)), './teams-chat-notice').text
    expect(main).toContain('teamsNoticeCardMessage(')
    expect(main).toContain('teamsNoticeTextMessage()')
    expect(main).toContain("from 'node:fs/promises'")
    expect(assets).toContain("from 'node:fs/promises'")
    expect(assets).toContain('join(resourcesPath, TEAMS_NOTICE_LOGO_FILE)')
    for (const src of [main, assets]) {
      expect(src).not.toContain('readFileSync')
      expect(src).not.toContain('existsSync')
      expect(src).not.toContain('await import(')
    }
    expect(shared).toContain('escapeTeamsNoticeHtml(text)')
    expect(shared).toContain('teamsNoticeHtml(TEAMS_NOTICE_TEXT)')
  })
})

describe('Teams notice card and plain-text fallback', () => {
  const NOW_EVENT = event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', CLASSIC_JOIN)
  const postsOf = (calls: Array<{ url: string; init?: RequestInit }>) => messageCalls(calls)

  it.each([
    [400, true],
    [404, true],
    [429, true],
    [499, true],
    [401, false],
    [403, false],
    [399, false],
    [500, false],
    [201, false]
  ] as const)('Graph status %s uses the text fallback: %s', async (status, fallsBack) => {
    const { d, calls } = scripted([NOW_EVENT], fallsBack ? [status, 200] : [status])
    const outcome = await tellTeamsMeetingChat(true, d)
    const posts = postsOf(calls)
    expect(bodyOf(posts[0]).body).toEqual({ contentType: 'html', content: NOTICE_HTML })
    expect(bodyOf(posts[0]).hostedContents).toHaveLength(1)
    expect(bodyOf(posts[0]).hostedContents?.[0]['@microsoft.graph.temporaryId']).toBe('1')
    if (fallsBack) {
      expect(outcome).toBe('posted')
      expect(posts).toHaveLength(2)
      expect(posts[1].url).toBe(posts[0].url)
      expect(bodyOf(posts[1])).toEqual({ body: { contentType: 'text', content: NOTICE } })
      expect(posts[1].init?.signal).toBe(posts[0].init?.signal)
      expect(posts[0].init?.headers).toMatchObject({ 'Content-Type': 'application/json' })
      expect(posts[1].init?.headers).toMatchObject({ 'Content-Type': 'application/json' })
      expect(vi.mocked(auditLog)).toHaveBeenCalledTimes(1)
      expect(vi.mocked(auditLog)).toHaveBeenCalledWith('teams.notice.posted', { variant: 'text' })
      return
    }
    expect(posts).toHaveLength(1)
    if (status >= 200 && status < 300) {
      expect(outcome).toBe('posted')
      expect(vi.mocked(auditLog)).toHaveBeenCalledWith('teams.notice.posted', { variant: 'card' })
      return
    }
    expect(outcome).toBe('failed')
    expect(vi.mocked(auditLog)).not.toHaveBeenCalled()
  })

  it('tells a meeting once when the card is rejected and the text line is posted', async () => {
    const { d, calls, toldDir } = scripted([NOW_EVENT], [400, 200])
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(await tellTeamsMeetingChat(true, d)).toBe('already-told')
    expect(postsOf(calls)).toHaveLength(2)
    expect(JSON.parse(readFileSync(join(toldDir, TOLD_FILE), 'utf8'))).toEqual([{ id: threadHash(THREAD), at: NOW }])
    resetTeamsNoticeMemory()
    expect(await tellTeamsMeetingChat(true, d)).toBe('already-told')
    expect(postsOf(calls)).toHaveLength(2)
    expect(vi.mocked(auditLog).mock.calls.filter((c) => c[0] === 'teams.notice.posted')).toEqual([
      ['teams.notice.posted', { variant: 'text' }]
    ])
    const logged = JSON.stringify((d.log as ReturnType<typeof vi.fn>).mock.calls)
    expect(logged).not.toContain(THREAD)
    expect(logged).not.toContain('recording')
    const detail = JSON.stringify(vi.mocked(auditLog).mock.calls)
    expect(detail).not.toContain(THREAD)
    expect(detail).not.toContain('Métis')
    expect(readFileSync(join(toldDir, TOLD_FILE), 'utf8')).not.toContain(THREAD)
  })

  it('a text fallback still tells the person the recording sentence that was posted', async () => {
    const { d, calls } = scripted([NOW_EVENT], [400, 200])
    const lines: string[] = []
    d.notify = (line) => lines.push(line)
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(bodyOf(postsOf(calls)[1]).body.content).toBe(NOTICE)
    expect(lines).toEqual([expect.stringContaining(NOTICE)])
    expect(lines[0]).not.toContain('taking notes')
    const logged = JSON.stringify((d.log as ReturnType<typeof vi.fn>).mock.calls)
    expect(logged).not.toContain(NOTICE)
  })

  it('a rejected text fallback does not count as told', async () => {
    const { d, calls, toldDir } = scripted([NOW_EVENT], [400, 403])
    expect(await tellTeamsMeetingChat(true, d)).toBe('failed')
    expect(postsOf(calls)).toHaveLength(2)
    expect(bodyOf(postsOf(calls)[1]).body).toEqual({ contentType: 'text', content: NOTICE })
    expect(vi.mocked(auditLog)).not.toHaveBeenCalled()
    expect(() => readFileSync(join(toldDir, TOLD_FILE), 'utf8')).toThrow()
    const again = scripted([NOW_EVENT], [201])
    expect(await tellTeamsMeetingChat(true, again.d)).toBe('posted')
    expect(bodyOf(postsOf(again.calls)[0]).body.contentType).toBe('html')
    expect(vi.mocked(auditLog)).toHaveBeenCalledWith('teams.notice.posted', { variant: 'card' })
  })

  it('a text fallback in one meeting still sends the card in another', async () => {
    const other = '19:meeting_other@thread.v2'
    const otherJoin = `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(other)}/0`
    const first = scripted([NOW_EVENT], [400, 200])
    expect(await tellTeamsMeetingChat(true, first.d)).toBe('posted')
    const second = scripted([event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', otherJoin)], [201])
    expect(await tellTeamsMeetingChat(true, second.d)).toBe('posted')
    expect(bodyOf(postsOf(second.calls)[0]).body.content).toBe(NOTICE_HTML)
    expect(postsOf(second.calls)[0].url).toContain(encodeURIComponent(other))
    expect(postsOf(first.calls)).toHaveLength(2)
  })

  it('a thrown text fallback does not post a third time', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const toldDir = tempToldDir()
    let n = 0
    const d: TeamsNoticeDeps = {
      now: () => NOW,
      toldDir,
      callTitles: async () => ['Weekly review | Microsoft Teams'],
      getToken: vi.fn(async () => 'tok'),
      fetch: vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        calls.push({ url, init })
        if (url.includes('/calendarView')) return ok({ value: [NOW_EVENT] })
        if (url.includes('/messages')) {
          n += 1
          if (n === 1) return { ok: false, status: 400, json: async () => ({}) } as unknown as Response
          throw new Error('offline')
        }
        return fail()
      }) as unknown as typeof fetch,
      log: vi.fn()
    }
    expect(await tellTeamsMeetingChat(true, d)).toBe('failed')
    expect(postsOf(calls)).toHaveLength(2)
    expect(vi.mocked(auditLog)).not.toHaveBeenCalled()
    expect(() => readFileSync(join(toldDir, TOLD_FILE), 'utf8')).toThrow()
    const again = scripted([NOW_EVENT], [201])
    expect(await tellTeamsMeetingChat(true, again.d)).toBe('posted')
  })

  it('does not post a third message when the card and the text line are both rejected', async () => {
    const { d, calls } = scripted([NOW_EVENT], [400, 400, 200])
    expect(await tellTeamsMeetingChat(true, d)).toBe('failed')
    const posts = postsOf(calls)
    expect(posts).toHaveLength(2)
    expect(bodyOf(posts[0]).body.contentType).toBe('html')
    expect(bodyOf(posts[1])).toEqual({ body: { contentType: 'text', content: NOTICE } })
    expect(bodyOf(posts[1]).hostedContents).toBeUndefined()
    expect(vi.mocked(auditLog)).not.toHaveBeenCalled()
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(postsOf(calls)).toHaveLength(3)
    expect(bodyOf(postsOf(calls)[2]).body.contentType).toBe('html')
  })

  it('a second Listen during the card post does not send another card', async () => {
    let release: (value: Response) => void = () => undefined
    const pending = new Promise<Response>((resolve) => {
      release = resolve
    })
    const { d, calls } = deps([NOW_EVENT])
    let messages = 0
    d.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, init })
      if (url.includes('/calendarView')) return ok({ value: [NOW_EVENT] })
      if (url.includes('/messages')) {
        messages += 1
        if (messages === 1) {
          await pending
          return { ok: false, status: 400, json: async () => ({}) } as unknown as Response
        }
        return ok({ id: 'm1' })
      }
      return fail()
    }) as unknown as typeof fetch
    const first = tellTeamsMeetingChat(true, d)
    await vi.waitFor(() => expect(postsOf(calls)).toHaveLength(1))
    expect(await tellTeamsMeetingChat(true, d)).toBe('already-told')
    release(ok({ id: 'gate' }))
    expect(await first).toBe('posted')
    expect(postsOf(calls)).toHaveLength(2)
    expect(bodyOf(postsOf(calls)[0]).body.contentType).toBe('html')
    expect(bodyOf(postsOf(calls)[1]).body.contentType).toBe('text')
  })

  it('resolves the logo from resourcesPath and from the bundle directory', async () => {
    const { teamsNoticeLogoPaths } = await import('./teams-meeting-notice')
    const mac = '/Applications/Metis.app/Contents/Resources'
    const bundle = '/Applications/Metis.app/Contents/Resources/app.asar/out/main'
    expect(teamsNoticeLogoPaths(mac, bundle)).toEqual([
      join(mac, 'teams-notice-logo.png'),
      join(bundle, '..', '..', 'build', 'teams-notice-logo.png')
    ])
    expect(teamsNoticeLogoPaths(undefined, bundle)).toEqual([
      join(bundle, '..', '..', 'build', 'teams-notice-logo.png')
    ])
    const winResources = 'C:\\Program Files\\Metis\\resources'
    expect(teamsNoticeLogoPaths(winResources, bundle)[0]).toBe(join(winResources, 'teams-notice-logo.png'))
  })

  it('prefers the packaged logo at resourcesPath over the build copy', async () => {
    const dir = tempToldDir()
    const bytes = Buffer.from('packaged-logo-not-the-build-file')
    writeFileSync(join(dir, 'teams-notice-logo.png'), bytes)
    const previous = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    Object.defineProperty(process, 'resourcesPath', { configurable: true, value: dir })
    try {
      const { d, calls } = deps([NOW_EVENT])
      expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
      const posted = bodyOf(postsOf(calls)[0]).hostedContents?.[0].contentBytes
      expect(posted).toBe(bytes.toString('base64'))
      expect(posted).not.toBe(readFileSync(LOGO).toString('base64'))
    } finally {
      if (previous) Object.defineProperty(process, 'resourcesPath', previous)
      else Reflect.deleteProperty(process, 'resourcesPath')
    }
  })

  it('uses the build logo when resourcesPath has no logo file', async () => {
    const dir = tempToldDir()
    const previous = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    Object.defineProperty(process, 'resourcesPath', { configurable: true, value: dir })
    try {
      const { d, calls } = deps([NOW_EVENT])
      expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
      const posted = bodyOf(postsOf(calls)[0]).hostedContents?.[0].contentBytes
      expect(posted).toBe(readFileSync(LOGO).toString('base64'))
    } finally {
      if (previous) Object.defineProperty(process, 'resourcesPath', previous)
      else Reflect.deleteProperty(process, 'resourcesPath')
    }
  })

  it('a missing logo posts nothing and can be tried again', async () => {
    const { d, calls, toldDir } = deps([NOW_EVENT])
    d.readLogo = vi.fn(async () => {
      throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    })
    expect(await tellTeamsMeetingChat(true, d)).toBe('failed')
    expect(postsOf(calls)).toHaveLength(0)
    expect(vi.mocked(auditLog)).not.toHaveBeenCalled()
    expect(d.log).toHaveBeenCalledTimes(1)
    expect(d.log).toHaveBeenCalledWith('[teams-notice] failed')
    expect(() => readFileSync(join(toldDir, TOLD_FILE), 'utf8')).toThrow()
    const again = deps([NOW_EVENT])
    expect(await tellTeamsMeetingChat(true, again.d)).toBe('posted')
    expect(bodyOf(postsOf(again.calls)[0]).body.contentType).toBe('html')
  })

  it('a logo read error other than a missing file posts nothing and can be tried again', async () => {
    const { d, calls } = deps([NOW_EVENT])
    d.readLogo = vi.fn(async () => {
      throw Object.assign(new Error('denied'), { code: 'EACCES' })
    })
    expect(await tellTeamsMeetingChat(true, d)).toBe('failed')
    expect(postsOf(calls)).toHaveLength(0)
    expect(vi.mocked(auditLog)).not.toHaveBeenCalled()
    const again = deps([NOW_EVENT])
    expect(await tellTeamsMeetingChat(true, again.d)).toBe('posted')
  })

  it('posts bilingual English-first consent and stopped notices with the Mantu logo via Graph hostedContents', async () => {
    const { d, calls } = scripted([NOW_EVENT], [201, 201])
    d.bilingualConsent = true
    d.userLanguage = 'French'
    d.systemLocale = 'en-US'
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    const firstPost = bodyOf(postsOf(calls)[0])
    expect(firstPost.body.contentType).toBe('html')
    expect(firstPost.body.content).toContain(
      '<img src="../hostedContents/1/$value" width="60" height="32" alt="Mantu">'
    )
    expect(firstPost.body.content).toContain('MÉTIS BY MANTU')
    expect(firstPost.body.content).toContain('I do not consent')
    expect(firstPost.body.content).toContain('Je ne consens pas')
    expect(firstPost.hostedContents?.[0].contentBytes).toBe(readFileSync(LOGO).toString('base64'))

    expect(await postTeamsRecordingStoppedNotice('French', d)).toBe('posted')
    const stoppedPost = bodyOf(postsOf(calls)[1])
    expect(stoppedPost.body.contentType).toBe('html')
    expect(stoppedPost.body.content).toContain('Métis has stopped recording because a participant did not consent.')
    expect(stoppedPost.body.content).toContain('Métis a arrêté l&#39;enregistrement')
    expect(stoppedPost.hostedContents?.[0].contentBytes).toBe(readFileSync(LOGO).toString('base64'))
  })
})
