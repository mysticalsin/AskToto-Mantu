/**
 * The cloud coach receives spoken words only. Channel labels and person names
 * stay out of the request, including names spoken inside an utterance.
 */

const LANGUAGE_SWITCH = /^\[conversation switches to .+\]$/
const CHANNEL_LABEL = /^(?:THEM|YOU|SPEAKER)(?: \(([^)\r\n]+)\))?: (.*)$/
const NAMED_SPEAKER = /^([^:\r\n]{1,80}): (.*)$/
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu
const MENTION = /@\p{L}[\p{L}\p{M}'.-]*/gu

interface Span {
  start: number
  end: number
  token: string
}

function fold(value: string): string {
  return value.normalize('NFC').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

function isLetter(ch: string): boolean {
  return ch !== '' && /\p{L}/u.test(ch)
}

function foldMap(source: string): { folded: string; toOrig: number[] } {
  let folded = ''
  const toOrig: number[] = []
  for (let i = 0; i < source.length; ) {
    const cp = source.codePointAt(i)!
    const ch = String.fromCodePoint(cp)
    const base = ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    for (let k = 0; k < base.length; k++) toOrig.push(i)
    folded += base
    i += ch.length
  }
  return { folded, toOrig }
}

function needlesFor(names: readonly string[]): string[] {
  const found = new Set<string>()
  for (const name of names) {
    const trimmed = name.trim()
    if (!trimmed) continue
    const forms = [trimmed, ...trimmed.split(/\s+/)]
    for (const form of forms) {
      const folded = fold(form)
      if (folded.length >= 2) found.add(folded)
    }
  }
  return [...found].sort((a, b) => b.length - a.length)
}

function redact(text: string, names: readonly string[]): string {
  const source = text.normalize('NFC')
  const spans: Span[] = []
  for (const match of source.matchAll(EMAIL)) {
    spans.push({ start: match.index, end: match.index + match[0].length, token: '[email]' })
  }
  for (const match of source.matchAll(MENTION)) {
    spans.push({ start: match.index, end: match.index + match[0].length, token: '[name]' })
  }
  const { folded, toOrig } = foldMap(source)
  for (const needle of needlesFor(names)) {
    let from = 0
    while (from <= folded.length - needle.length) {
      const at = folded.indexOf(needle, from)
      if (at < 0) break
      const before = at === 0 ? '' : folded[at - 1]!
      const afterAt = at + needle.length
      const after = afterAt >= folded.length ? '' : folded[afterAt]!
      if (!isLetter(before) && !isLetter(after)) {
        const start = toOrig[at]!
        const end = afterAt >= toOrig.length ? source.length : toOrig[afterAt]!
        spans.push({ start, end, token: '[name]' })
      }
      from = at + needle.length
    }
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end)
  let out = ''
  let pos = 0
  for (const span of spans) {
    if (span.start < pos) continue
    out += source.slice(pos, span.start) + span.token
    pos = span.end
  }
  return out + source.slice(pos)
}

/** Drop labels, then redact known names, mentions, and emails inside the words. */
export function coachTranscriptText(rendered: string, knownNames: readonly string[] = []): string {
  const harvested: string[] = []
  const utterances: string[] = []
  for (const line of rendered.split('\n')) {
    if (LANGUAGE_SWITCH.test(line)) continue
    const channel = CHANNEL_LABEL.exec(line)
    if (channel) {
      if (channel[1]) harvested.push(channel[1])
      utterances.push(channel[2] ?? '')
      continue
    }
    const named = NAMED_SPEAKER.exec(line)
    if (named) {
      harvested.push(named[1])
      utterances.push(named[2])
      continue
    }
    utterances.push(line)
  }
  return redact(utterances.join('\n'), [...knownNames, ...harvested]).trim()
}

/** Names attached to live lines. A missing list yields nothing to redact. */
export function coachNames(lines: readonly { name?: string }[] | undefined): string[] {
  return (lines ?? []).map((line) => line.name ?? '')
}

/** Full coach prompt. Empty when the transcript has no spoken words left. */
export function coachRequestPrompt(
  instructions: string,
  renderedTranscript: string,
  knownNames: readonly string[] = []
): string {
  const text = coachTranscriptText(renderedTranscript, knownNames)
  if (!text) return ''
  return `${instructions}\n\nTranscript:\n"""\n${text}\n"""`
}
