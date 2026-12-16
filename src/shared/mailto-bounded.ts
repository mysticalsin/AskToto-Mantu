/**
 * Builds a `mailto:` URL that never exceeds a character limit (Windows ShellExecute fails past roughly
 * 2,000). The caller passes the limit; the house value is MAX_MAILTO_URL_CHARS in the feedback feature.
 * Pure: no Electron, no clipboard. The caller copies the full text when `truncated` is true.
 */

/** Last line of a cut body, so the reader knows to paste the rest from the clipboard. */
export const MAILTO_CUT_NOTE = '[Cut to fit. The full recap is on your clipboard: paste it here.]'

/** What `mail:openDraft` reports. `copied` is true only when the full text really reached the clipboard. */
export interface MailDraftResult {
  opened: boolean
  truncated: boolean
  copied: boolean
}

const CRLF = '\r\n'
/** When the subject is oversized, keep at least this many encoded chars of room for the body. */
const MIN_BODY_ROOM = 200
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

const enc = encodeURIComponent
const wellFormed = (text: string): string => text.replace(LONE_SURROGATE, '�')
const head = (subject: string): string => `mailto:?subject=${enc(subject)}&body=`

/**
 * `truncated` means the body was cut (its last line is then MAILTO_CUT_NOTE). A subject that alone is too long is
 * shortened without setting it. `maxChars` must leave room for the note: about 400 or more (the house limit does).
 */
export function boundedMailtoUrl(subject: string, body: string, maxChars: number): { url: string; truncated: boolean } {
  const cleanSubject = wellFormed(subject).replace(/[\r\n]+/g, ' ')
  const lines = wellFormed(body).split(/\r\n|\r|\n/)
  const whole = `${head(cleanSubject)}${enc(lines.join(CRLF))}`
  if (whole.length <= maxChars) return { url: whole, truncated: false }

  const note = enc(MAILTO_CUT_NOTE)
  const gap = enc(CRLF + CRLF)
  const subjectChars = Array.from(cleanSubject)
  const fixed = gap.length + note.length
  while (subjectChars.length > 0 && head(subjectChars.join('')).length + fixed > maxChars - MIN_BODY_ROOM) {
    subjectChars.pop()
  }
  const prefix = head(subjectChars.join(''))
  // Only the subject was too long: the body still goes whole, so nothing needs the clipboard.
  const wholeBody = enc(lines.join(CRLF))
  if (prefix.length + wholeBody.length <= maxChars) return { url: `${prefix}${wholeBody}`, truncated: false }
  const budget = maxChars - prefix.length - gap.length - note.length

  // Leading blank lines carry nothing and could leave the cut body empty: start at the first line with text.
  const first = lines.findIndex((line) => line.trim() !== '')
  const content = first > 0 ? lines.slice(first) : lines
  const kept: string[] = []
  let used = 0
  for (const line of content) {
    const cost = enc(line).length + (kept.length > 0 ? enc(CRLF).length : 0)
    if (used + cost > budget) break
    kept.push(line)
    used += cost
  }
  if (kept.length === 0) {
    // One line alone is too long. Cut it on a whole character (code point), never inside an escape.
    let partial = ''
    let partialCost = 0
    for (const char of Array.from(content[0] ?? '')) {
      const cost = enc(char).length
      if (partialCost + cost > budget) break
      partial += char
      partialCost += cost
    }
    if (partial) kept.push(partial)
  }
  while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop()

  const text = kept.length > 0 ? `${kept.join(CRLF)}${CRLF}${CRLF}${MAILTO_CUT_NOTE}` : MAILTO_CUT_NOTE
  return { url: `${prefix}${enc(text)}`, truncated: true }
}
