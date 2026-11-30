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
const YAML_CONTROL = /[\x00-\x1f\x7f]/g
const SAFE_UNQUOTED_YAML_FLOW = /^(?!\s)(?!.*[,[\]{}:#"'\\])(?![-?&*!|>%@`~])(?:[^\s]|[^\s].*[^\s])$/
const YAML_RESERVED_SCALAR = /^(?:true|false|null|yes|no|on|off|---|\.\.\.)$/i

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

/** Encode one YAML flow-sequence item (`[a, b]`). Safe plain items stay unquoted for readability and
 *  backwards compatibility; anything empty, with leading/trailing space, flow/indicator characters
 *  (`, [ ] { } : # ' " \`, leading `- ? & * ! | > % @ ` ~`), or YAML reserved literals is emitted as
 *  a double-quoted YAML scalar with `\` and `"` escaped. Line breaks and controls are folded first. */
export const yamlFlowItem = (s: string): string => {
  const folded = foldYamlLineBreak(s).replace(YAML_CONTROL, ' ')
  if (SAFE_UNQUOTED_YAML_FLOW.test(folded) && !YAML_RESERVED_SCALAR.test(folded)) return folded
  return `"${folded.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** Parse a decoded YAML flow-sequence body (`a, "b, c", "say \"hi\""`) into individual items,
 *  preserving commas inside double-quoted scalars and unescaping `\"` and `\\`. */
export function parseYamlFlowList(raw: string | undefined): string[] {
  if (!raw) return []
  const items: string[] = []
  let i = 0
  const n = raw.length
  while (i < n) {
    while (i < n && (raw[i] === ' ' || raw[i] === '\t' || raw[i] === ',')) i++
    if (i >= n) break
    if (raw[i] === '"') {
      i++
      let value = ''
      while (i < n && raw[i] !== '"') {
        if (raw[i] === '\\' && i + 1 < n) {
          value += raw[i + 1]
          i += 2
        } else {
          value += raw[i++]
        }
      }
      if (i < n && raw[i] === '"') i++
      while (i < n && raw[i] !== ',') i++
      if (value.trim()) items.push(value)
    } else {
      const start = i
      while (i < n && raw[i] !== ',') i++
      const trimmed = raw.slice(start, i).trim()
      if (trimmed) items.push(trimmed)
    }
  }
  return items
}

/** Neutralize any line that would be parsed as a markdown heading (e.g. "## Sneaky heading") inside a
 *  user-authored debrief body. Without this, a heading-shaped line in the user's OWN text is
 *  indistinguishable from a real document section — both to appendDebrief's own replace-boundary search
 *  below and to any markdown renderer. Escaping the leading `#`s keeps the text fully visible, just not
 *  heading syntax. */
export function escapeHeadingLines(s: string): string {
  return s.replace(/^(#{1,6})(\s)/gm, '\\$1$2')
}
