import { randomBytes } from 'node:crypto'
import { cutText } from './transcript-format'

export const pad = (n: number): string => String(n).padStart(2, '0')
/** The title part of a meeting's file name: Latin letters without their accents, other scripts as written. */
export function slug(s: string): string {
  const folded = s
    .normalize('NFD')
    .replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, '$1')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+/, '')
  // A file name holds 255 bytes, and the date and the endings need their share.
  let name = cutText(folded, 60)
  while (Buffer.byteLength(name) > 120) name = cutText(name, name.length - 1)
  return name.replace(/-+$/, '') || 'meeting'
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
export const cleanTitle = (s: string, max = 100): string => {
  // Collapse whitespace, strip control/newline chars, limit length for YAML/frontmatter safety.
  const oneLine = (s || '')
    .replace(/[\r\n\x00-\x08\x0b\x0c\x0e-\x1f\u0085\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cutText(oneLine, max)
}
export const yamlSafeTitle = (s: string): string =>
  s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r\n|[\n\r\u0085\u2028\u2029]/g, ' ')

/** Neutralize any line that would be parsed as a markdown heading (e.g. "## Sneaky heading") inside a
 *  user-authored debrief body. Without this, a heading-shaped line in the user's OWN text is
 *  indistinguishable from a real document section — both to appendDebrief's own replace-boundary search
 *  below and to any markdown renderer. Escaping the leading `#`s keeps the text fully visible, just not
 *  heading syntax. */
export function escapeHeadingLines(s: string): string {
  return s.replace(/^(#{1,6})(\s)/gm, '\\$1$2')
}
