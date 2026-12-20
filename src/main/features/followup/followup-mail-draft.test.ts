import { describe, expect, it } from 'vitest'
import {
  MAX_MAILTO_URL_CHARS,
  buildFollowupEml,
  openFollowupMailDraft,
  type FollowupMailDeps
} from './followup-mail-draft'

const HOUR = 3_600_000
const NOW = 1_800_000_000_000
const DIR = '/ud/mail-drafts'
// The code joins paths with node:path, which uses backslashes on Windows; the fake disk keys are always POSIX.
const posix = (p: string): string => p.replace(/\\/g, '/')

function decodeEml(eml: string): { headers: Record<string, string>; subject: string; body: string } {
  const [head, ...rest] = eml.split('\r\n\r\n')
  const unfolded = head.replace(/\r\n[ \t]+/g, ' ')
  const headers: Record<string, string> = {}
  for (const line of unfolded.split('\r\n')) {
    const i = line.indexOf(':')
    headers[line.slice(0, i)] = line.slice(i + 1).trim()
  }
  const subject = headers['Subject'].replace(/=\?UTF-8\?B\?([^?]*)\?=\s*/g, (_m, b64: string) =>
    Buffer.from(b64, 'base64').toString('utf8')
  )
  const body = Buffer.from(rest.join('\r\n\r\n').replace(/\r\n/g, ''), 'base64').toString('utf8')
  return { headers, subject, body }
}

function makeDeps(over: Partial<FollowupMailDeps> = {}) {
  const files = new Map<string, { data: string; mode: number | undefined; mtimeMs: number }>()
  const dirModes: Array<number | undefined> = []
  const opened: string[] = []
  const urls: string[] = []
  const clip: string[] = []
  const deps: FollowupMailDeps = {
    platform: 'darwin',
    draftsDir: DIR,
    now: () => NOW,
    openEml: async (p) => {
      opened.push(posix(p))
      return true
    },
    openExternal: async (u) => {
      urls.push(u)
    },
    writeClipboard: (t) => {
      clip.push(t)
    },
    fs: {
      mkdir: async (_p, o) => {
        dirModes.push(o?.mode)
      },
      writeFile: async (p, data, o) => {
        files.set(posix(p), { data, mode: o?.mode, mtimeMs: NOW })
      },
      readdir: async () => [...files.keys()].map((p) => p.slice(DIR.length + 1)),
      stat: async (p) => ({ mtimeMs: files.get(posix(p))?.mtimeMs ?? NOW }),
      rm: async (p) => {
        files.delete(posix(p))
      }
    },
    ...over
  }
  return { deps, files, dirModes, opened, urls, clip }
}

const BODY = 'Hello team,\n\nDecisions: ship Friday.\n- Use the new flow\nThanks, Zoë'

describe('openFollowupMailDraft', () => {
  it('darwin with Outlook: opens a 0o600 .eml carrying the whole body, clipboard untouched', async () => {
    const t = makeDeps()
    const r = await openFollowupMailDraft({ subject: 'Suivi: réunion équipe', body: BODY }, t.deps)
    expect(r).toEqual({ via: 'outlook', opened: true, copied: false })
    expect(t.opened).toHaveLength(1)
    const file = t.files.get(t.opened[0])!
    expect(t.opened[0]).toMatch(/\/ud\/mail-drafts\/followup-\d+\.eml$/)
    expect(file.mode).toBe(0o600)
    expect(t.dirModes).toContain(0o700)
    const eml = decodeEml(file.data)
    expect(eml.body).toBe(BODY.replace(/\n/g, '\r\n'))
    expect(eml.subject).toBe('Suivi: réunion équipe')
    expect(eml.headers['X-Unsent']).toBe('1')
    expect(t.clip).toEqual([])
    expect(t.urls).toEqual([])
  })

  it('falls back to mailto with the full body when Outlook cannot open it', async () => {
    const t = makeDeps({ openEml: async () => false })
    const r = await openFollowupMailDraft({ subject: 'S', body: BODY }, t.deps)
    expect(r).toEqual({ via: 'mail', opened: true, copied: false })
    expect(t.urls).toHaveLength(1)
    expect(t.urls[0]).toContain(encodeURIComponent(BODY))
    expect(t.clip).toEqual([])
    // The unopened draft holds meeting content, so it is removed at once.
    expect([...t.files.keys()]).toEqual([])
  })

  it('win32 long body: full text on the clipboard, short URL with a paste line', async () => {
    const t = makeDeps({ platform: 'win32' })
    const long = 'Une phrase assez longue pour dépasser la limite. '.repeat(120)
    const r = await openFollowupMailDraft({ subject: 'Follow-up', body: long }, t.deps)
    expect(r).toEqual({ via: 'mail', opened: true, copied: true })
    expect(t.clip).toEqual([long])
    expect(t.urls[0].length).toBeLessThanOrEqual(MAX_MAILTO_URL_CHARS)
    expect(t.urls[0]).toContain(encodeURIComponent('Métis copied the full text. Paste it here (Ctrl+V).'))
    expect(t.files.size).toBe(0)
  })

  it('win32 short body: whole body in the URL, no clipboard', async () => {
    const t = makeDeps({ platform: 'win32' })
    const r = await openFollowupMailDraft({ subject: 'Follow-up', body: 'Short note.' }, t.deps)
    expect(r).toEqual({ via: 'mail', opened: true, copied: false })
    expect(t.urls[0]).toBe(`mailto:?subject=Follow-up&body=${encodeURIComponent('Short note.')}`)
    expect(t.clip).toEqual([])
  })

  it('darwin mailto fallback uses Cmd+V when even 32000 chars do not fit', async () => {
    const t = makeDeps({ openEml: async () => false })
    const r = await openFollowupMailDraft({ subject: 'S', body: 'é'.repeat(20_000) }, t.deps)
    expect(r.copied).toBe(true)
    expect(t.urls[0]).toContain(encodeURIComponent('Métis copied the full text. Paste it here (Cmd+V).'))
  })

  it('openExternal rejects: the full text goes to the clipboard and opened is false', async () => {
    const t = makeDeps({
      platform: 'win32',
      openExternal: async () => {
        throw new Error('No handler for mailto')
      }
    })
    const r = await openFollowupMailDraft({ subject: 'S', body: BODY }, t.deps)
    expect(r).toEqual({ via: 'mail', opened: false, copied: true })
    expect(t.clip).toEqual([BODY])
  })

  it('openExternal rejects and the clipboard throws: copied is false, nothing claims a copy', async () => {
    const t = makeDeps({
      platform: 'win32',
      openExternal: async () => {
        throw new Error('boom')
      },
      writeClipboard: () => {
        throw new Error('clipboard busy')
      }
    })
    expect(await openFollowupMailDraft({ subject: 'S', body: BODY }, t.deps)).toEqual({
      via: 'mail',
      opened: false,
      copied: false
    })
  })

  it('a long body with a clipboard that refuses opens no paste prompt and reports copied false', async () => {
    const t = makeDeps({
      platform: 'win32',
      writeClipboard: () => {
        throw new Error('clipboard busy')
      }
    })
    const r = await openFollowupMailDraft({ subject: 'S', body: 'word '.repeat(2000) }, t.deps)
    expect(r).toEqual({ via: 'mail', opened: false, copied: false })
    expect(t.urls).toEqual([])
  })

  it('a long body whose paste prompt cannot open still reports the full text copied', async () => {
    const t = makeDeps({
      platform: 'win32',
      openExternal: async () => {
        throw new Error('boom')
      }
    })
    const r = await openFollowupMailDraft({ subject: 'S', body: 'word '.repeat(2000) }, t.deps)
    expect(r).toEqual({ via: 'mail', opened: false, copied: true })
  })

  it('a lone surrogate in the subject or body does not throw and becomes U+FFFD in the link', async () => {
    const t = makeDeps({ platform: 'win32' })
    const r = await openFollowupMailDraft({ subject: 'Hi \uD83D', body: 'bad \uDE00 tail' }, t.deps)
    expect(r).toEqual({ via: 'mail', opened: true, copied: false })
    expect(decodeURIComponent(t.urls[0])).toBe('mailto:?subject=Hi \uFFFD&body=bad \uFFFD tail')
  })

  it('a very long subject is shortened on whole code points so the paste URL stays within the cap', async () => {
    const t = makeDeps({ platform: 'win32' })
    const subject = 'Récap 😀 '.repeat(300)
    const r = await openFollowupMailDraft({ subject, body: 'word '.repeat(2000) }, t.deps)
    expect(r).toEqual({ via: 'mail', opened: true, copied: true })
    expect(t.urls[0].length).toBeLessThanOrEqual(MAX_MAILTO_URL_CHARS)
    expect(t.urls[0]).toContain(encodeURIComponent('Métis copied the full text. Paste it here (Ctrl+V).'))
    const shown = decodeURIComponent(/subject=([^&]*)&/.exec(t.urls[0])![1])
    expect(subject.startsWith(shown)).toBe(true)
    expect(t.clip).toEqual(['word '.repeat(2000)])
  })

  it('a body that fits keeps its link and only the subject is shortened, never the clipboard', async () => {
    const t = makeDeps({ platform: 'win32' })
    const subject = 'Récap 😀 '.repeat(300)
    const r = await openFollowupMailDraft({ subject, body: 'Short body' }, t.deps)
    expect(r).toEqual({ via: 'mail', opened: true, copied: false })
    expect(t.clip).toEqual([])
    expect(t.urls[0].length).toBeLessThanOrEqual(MAX_MAILTO_URL_CHARS)
    expect(t.urls[0].endsWith(`&body=${encodeURIComponent('Short body')}`)).toBe(true)
    const shown = decodeURIComponent(/subject=([^&]*)&/.exec(t.urls[0])![1])
    expect(shown.length).toBeGreaterThan(0)
    expect(subject.startsWith(shown)).toBe(true)
  })

  it('shortens a 200k-char subject in one pass', async () => {
    const t = makeDeps({ platform: 'win32' })
    const r = await openFollowupMailDraft({ subject: 'é'.repeat(200_000), body: 'Short body' }, t.deps)
    expect(r).toEqual({ via: 'mail', opened: true, copied: false })
    expect(t.urls[0].length).toBeLessThanOrEqual(MAX_MAILTO_URL_CHARS)
  })

  it('prunes only followup-*.eml older than 24 h', async () => {
    const t = makeDeps()
    t.files.set(`${DIR}/followup-1.eml`, { data: 'x', mode: 0o600, mtimeMs: NOW - 25 * HOUR })
    t.files.set(`${DIR}/followup-2.eml`, { data: 'x', mode: 0o600, mtimeMs: NOW - 1 * HOUR })
    t.files.set(`${DIR}/other.eml`, { data: 'x', mode: 0o600, mtimeMs: NOW - 99 * HOUR })
    t.files.set(`${DIR}/notes.txt`, { data: 'x', mode: 0o600, mtimeMs: NOW - 99 * HOUR })
    await openFollowupMailDraft({ subject: 'S', body: 'b' }, t.deps)
    expect(t.files.has(`${DIR}/followup-1.eml`)).toBe(false)
    expect(t.files.has(`${DIR}/followup-2.eml`)).toBe(true)
    expect(t.files.has(`${DIR}/other.eml`)).toBe(true)
    expect(t.files.has(`${DIR}/notes.txt`)).toBe(true)
  })

  it('never marks the text as cut and never cuts the text', async () => {
    const outputs: string[] = []
    // Past the 32000-char darwin mailto limit (and the win32 one): the whole text goes to the clipboard.
    const huge = 'word '.repeat(7000)
    for (const platform of ['darwin', 'win32'] as const) {
      const t = makeDeps({ platform, openEml: async () => false })
      await openFollowupMailDraft({ subject: 'S', body: huge }, t.deps)
      outputs.push(...t.urls.map((u) => decodeURIComponent(u)), ...t.clip)
      expect(t.clip).toEqual([huge])
    }
    // Fits the darwin mailto when Outlook does not open it: the whole text is in the URL.
    const text = 'word '.repeat(2000)
    const mail = makeDeps({ openEml: async () => false })
    await openFollowupMailDraft({ subject: 'S', body: text }, mail.deps)
    expect(mail.urls[0]).toContain(encodeURIComponent(text))
    expect(mail.clip).toEqual([])
    outputs.push(...mail.urls.map((u) => decodeURIComponent(u)))
    // Outlook path: the .eml carries the whole text.
    const outlook = makeDeps()
    await openFollowupMailDraft({ subject: 'S', body: text }, outlook.deps)
    const drafts = [...outlook.files.values()].map((f) => f.data)
    expect(drafts).toHaveLength(1)
    expect(decodeEml(drafts[0]).body).toBe(text.replace(/\n/g, '\r\n'))
    outputs.push(...drafts)
    for (const o of outputs) expect(o).not.toMatch(/truncat|cut to fit/i)
  })
})

describe('buildFollowupEml', () => {
  it('keeps an ASCII subject plain and encoded words within 75 chars', () => {
    const plain = decodeEml(buildFollowupEml({ subject: 'Follow-up', body: 'x' }))
    expect(plain.headers['Subject']).toBe('Follow-up')
    expect(plain.headers['To']).toBeUndefined()
    expect(plain.headers['MIME-Version']).toBe('1.0')
    const subject = 'Suivi très détaillé '.repeat(8)
    const eml = buildFollowupEml({ subject, body: 'x' })
    const words = eml.match(/=\?UTF-8\?B\?[^?]*\?=/g) ?? []
    expect(words.length).toBeGreaterThan(1)
    for (const w of words) expect(w.length).toBeLessThanOrEqual(75)
    expect(decodeEml(eml).subject).toBe(subject)
  })
})
