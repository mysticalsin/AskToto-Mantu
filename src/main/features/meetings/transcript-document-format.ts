import { randomBytes } from 'node:crypto'

export const pad = (n: number): string => String(n).padStart(2, '0')
export function slug(s: string): string {
  return (
    (s || 'meeting')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'meeting'
  )
}
export function stamp(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}
/** Non-reversible filename segment used in place of the title slug when encryptTranscripts is on — the
 *  file CONTENTS are already encrypted, but a readable `-${slug(title)}` in the filename itself leaks the
 *  plaintext title at rest (e.g. via a OneDrive-synced folder listing). A random token carries no
 *  relationship to the title (unlike a hash, which a small guessable title space could dictionary-attack).
 *  Keeps the `stamp(started)-` prefix untouched so recall.ts's STUB_FILENAME_TIMESTAMP/NOTE_FILENAME
 *  regexes (timestamp-prefix only) still recognize the file as a real meeting/note. */
export function opaqueNamePart(): string {
  return randomBytes(6).toString('hex')
}
const YAML_LINE_BREAK = /\r\n|[\n\r\u0085\u2028\u2029]/g

export const foldYamlLineBreak = (s: string): string => s.replace(YAML_LINE_BREAK, ' ')

export const cleanTitle = (s: string): string => {
  // Collapse whitespace, strip control/newline chars, and cap length at a code-point boundary.
  const cleaned = (s || '')
    .replace(/[\r\n\u0085\u2028\u2029\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length <= 100) return cleaned
  const end = cleaned.charCodeAt(99)
  return cleaned.slice(0, end >= 0xd800 && end <= 0xdbff ? 99 : 100)
}
export const yamlSafeTitle = (s: string): string => foldYamlLineBreak(s.replace(/\\/g, '\\\\').replace(/"/g, '\\"'))

/** Neutralize line breaks and flow-list brackets inside unquoted YAML flow sequence items (`[a, b]`). */
export const yamlFlowItem = (s: string): string => yamlSafeTitle(s).replace(/[[\]]/g, ' ')

/** Neutralize any line that would be parsed as a markdown heading (e.g. "## Sneaky heading") inside a
 *  user-authored debrief body. Without this, a heading-shaped line in the user's OWN text is
 *  indistinguishable from a real document section — both to appendDebrief's own replace-boundary search
 *  below and to any markdown renderer. Escaping the leading `#`s keeps the text fully visible, just not
 *  heading syntax. */
export function escapeHeadingLines(s: string): string {
  return s.replace(/^(#{1,6})(\s)/gm, '\\$1$2')
}
