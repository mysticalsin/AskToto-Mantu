import { join } from 'node:path'
import type { MailDraftResult } from '../../../shared/mail-draft'

/**
 * Review "Email" for the meeting follow-up and the one-click recap (specs 005). The whole text always reaches the mail draft: as an
 * unsent .eml in desktop Outlook on macOS, else a mailto: with the full body when the URL fits,
 * else the text on the clipboard with a one-line paste prompt. Nothing is ever cut.
 */

/** Windows mail clients drop a mailto: URL past about 2,000 chars; stay under it. */
export const MAX_MAILTO_URL_CHARS = 1900
const DARWIN_MAILTO_URL_CHARS = 32_000
const PRUNE_AGE_MS = 24 * 3_600_000
const WORD_PREFIX = '=?UTF-8?B?'
const WORD_SUFFIX = '?='
/** 75 chars per encoded-word minus the 12 of wrapper leaves 63 base64 chars = 45 raw bytes. */
const MAX_WORD_BYTES = 45

export interface FollowupMailInput {
  subject: string
  body: string
}

export interface FollowupMailFs {
  mkdir: (path: string, options: { recursive: true; mode: number }) => Promise<unknown>
  writeFile: (path: string, data: string, options: { mode: number }) => Promise<void>
  readdir: (path: string) => Promise<string[]>
  stat: (path: string) => Promise<{ mtimeMs: number }>
  rm: (path: string) => Promise<void>
}

export interface FollowupMailDeps {
  platform: NodeJS.Platform
  draftsDir: string
  now: () => number
  openEml: (path: string) => Promise<boolean>
  openExternal: (url: string) => Promise<void>
  writeClipboard: (text: string) => void
  fs: FollowupMailFs
}

function wrapBase64(buffer: Buffer): string {
  const raw = buffer.toString('base64')
  const lines: string[] = []
  for (let i = 0; i < raw.length; i += 76) lines.push(raw.slice(i, i + 76))
  return lines.join('\r\n')
}

/** RFC 2047 encoded-words, each at most 75 chars, split on code point boundaries. */
function encodeSubject(subject: string): string {
  const clean = subject.replace(/[\r\n]+/g, ' ')
  if (/^[\x20-\x7e]*$/.test(clean)) return clean
  const words: string[] = []
  let chunk = ''
  let bytes = 0
  for (const ch of clean) {
    const size = Buffer.byteLength(ch, 'utf8')
    if (bytes + size > MAX_WORD_BYTES) {
      words.push(chunk)
      chunk = ''
      bytes = 0
    }
    chunk += ch
    bytes += size
  }
  if (chunk) words.push(chunk)
  return words.map((w) => `${WORD_PREFIX}${Buffer.from(w, 'utf8').toString('base64')}${WORD_SUFFIX}`).join('\r\n ')
}

export function buildFollowupEml(input: FollowupMailInput): string {
  const body = input.body.replace(/\r\n|\r|\n/g, '\r\n')
  return [
    `Subject: ${encodeSubject(input.subject)}`,
    'X-Unsent: 1',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(Buffer.from(body, 'utf8')),
    ''
  ].join('\r\n')
}

async function pruneOldDrafts(deps: FollowupMailDeps): Promise<void> {
  const cutoff = deps.now() - PRUNE_AGE_MS
  for (const name of await deps.fs.readdir(deps.draftsDir)) {
    if (!/^followup-.*\.eml$/.test(name)) continue
    const path = join(deps.draftsDir, name)
    try {
      if ((await deps.fs.stat(path)).mtimeMs < cutoff) await deps.fs.rm(path)
    } catch {
      // A file that vanished or cannot be removed is not worth failing the draft for.
    }
  }
}

async function tryOutlook(input: FollowupMailInput, deps: FollowupMailDeps): Promise<boolean> {
  const path = join(deps.draftsDir, `followup-${deps.now()}.eml`)
  let opened = false
  try {
    await deps.fs.mkdir(deps.draftsDir, { recursive: true, mode: 0o700 })
    await pruneOldDrafts(deps).catch(() => undefined)
    await deps.fs.writeFile(path, buildFollowupEml(input), { mode: 0o600 })
    opened = await deps.openEml(path)
  } catch {
    opened = false
  }
  // The draft holds meeting content: when Outlook did not take it, do not leave it on disk.
  if (!opened) await deps.fs.rm(path).catch(() => undefined)
  return opened
}

/** encodeURIComponent throws a URIError on a lone surrogate: swap each for U+FFFD first. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g
const wellFormed = (text: string): string => text.replace(LONE_SURROGATE, '\uFFFD')

const mailto = (subject: string, body: string): string =>
  `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`

/**
 * Keeps the longest whole-code-point prefix of the subject that lets the URL fit; the body is never touched.
 * One pass: a well-formed string encodes code point by code point, so each one's cost is known up front.
 */
function fitSubject(subject: string, body: string, cap: number): string {
  let room = cap - mailto('', body).length
  let kept = ''
  for (const ch of subject) {
    const cost = encodeURIComponent(ch).length
    if (cost > room) break
    room -= cost
    kept += ch
  }
  return kept
}

function tryCopy(text: string, deps: FollowupMailDeps): boolean {
  try {
    deps.writeClipboard(text)
    return true
  } catch {
    // The clipboard refused. Say so, so the screen never claims a copy that did not happen.
    return false
  }
}

export async function openFollowupMailDraft(
  input: FollowupMailInput,
  deps: FollowupMailDeps
): Promise<MailDraftResult> {
  const darwin = deps.platform === 'darwin'
  if (darwin && (await tryOutlook(input, deps))) return { via: 'outlook', opened: true, copied: false }

  const cap = darwin ? DARWIN_MAILTO_URL_CHARS : MAX_MAILTO_URL_CHARS
  const subject = wellFormed(input.subject).replace(/[\r\n]+/g, ' ')
  const body = wellFormed(input.body)
  // The body goes in whole whenever it fits a link; only the subject is shortened to make room.
  if (mailto('', body).length <= cap) {
    try {
      await deps.openExternal(mailto(fitSubject(subject, body, cap), body))
      return { via: 'mail', opened: true, copied: false }
    } catch {
      return { via: 'mail', opened: false, copied: tryCopy(input.body, deps) }
    }
  }
  // Too long for a link: the full text goes to the clipboard and the email carries a one-line paste prompt.
  if (!tryCopy(input.body, deps)) return { via: 'mail', opened: false, copied: false }
  const paste = `Métis copied the full text. Paste it here (${darwin ? 'Cmd' : 'Ctrl'}+V).`
  try {
    await deps.openExternal(mailto(fitSubject(subject, paste, cap), paste))
    return { via: 'mail', opened: true, copied: true }
  } catch {
    return { via: 'mail', opened: false, copied: true }
  }
}
