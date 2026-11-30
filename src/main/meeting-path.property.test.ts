import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  hasMeetingFlag,
  type MeetingDocument,
  parse,
  serialize,
  setMeetingField
} from './features/meetings/meeting-document'
import { safeMeetingBasename } from './meeting-path'

/** Fixed so a CI failure reprints the same counterexample. Logged once per property. */
const SEED = 20261129

type Eol = '\n' | '\r\n'
type ConfSpec = [string[], Array<[number, string]>, Eol, boolean, string[]]

const DRIVE_LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')
const KEY_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_'.split('')
const SAFE_STEM_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._- '.split('')
const PATH_PREFIXES = ['', '../', '..\\', 'a\\', 'dir/', '/tmp/meetings/../', 'C:\\Users\\x\\']
const TRAVERSAL_PREFIXES = ['../../', '..\\..\\', '/a/../b/']
const BOOKKEEPING_BASES = ['index.md', 'readme.md']
const EOLS: Eol[] = ['\n', '\r\n']
const CONF_KEYS = ['confidential', 'CONFIDENTIAL', 'Confidential', 'cOnFiDeNtIaL']
const CONF_VALUES = ['true', 'false', '"true"', '"false"', 'TRUE', 'FALSE']
const CONF_TRUE_LINES = ['confidential: true', 'CONFIDENTIAL: true', 'Confidential: "true"']

function permuteCase(text: string, mask: boolean[]): string {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    out += mask[i] ? text[i].toUpperCase() : text[i].toLowerCase()
  }
  return out
}

function isBareDelimiterLine(line: string): boolean {
  return line.startsWith('---') && /^[ \t]*$/.test(line.slice(3))
}

function joinChars(chars: string[]): string {
  return chars.join('')
}

function formatBookkeeping([prefix, base, mask]: [string, string, boolean[]]): string {
  return `${prefix}${permuteCase(base, mask)}`
}

function formatDriveRelative([drive, stem]: [string, string]): string {
  return `${drive}:${stem}.md`
}

function formatNulPath([prefix, left, right]: [string, string, string]): string {
  return `${prefix}${left}\0${right}.md`
}

function formatTraversal([prefix, stem]: [string, string]): string {
  return `${prefix}${stem}.md`
}

function appendMd(text: string): string {
  return `${text}.md`
}

function stripLineBreaks(text: string): string {
  return text.replace(/[\r\n]/g, '')
}

function formatKvLine([key, value]: [string, string]): string {
  return `${key}: ${value}`
}

function isNonConfidentialKey(key: string): boolean {
  return key.toLowerCase() !== 'confidential'
}

function isSafeBodyLine(line: string): boolean {
  return !isBareDelimiterLine(line)
}

function buildDoc([lines, eol, emptyBody, rawBody]: [string[], Eol, boolean, string]): MeetingDocument {
  return { lines, eol, body: emptyBody ? '' : `${eol}${rawBody}` }
}

function interleaveLines(base: string[], extras: Array<[number, string]>): string[] {
  const out = [...base]
  for (const [pos, line] of extras) {
    const idx = pos % (out.length + 1)
    out.splice(idx, 0, line)
  }
  return out
}

function buildConfDoc([base, extras, eol, emptyBody, bodyLines]: ConfSpec): MeetingDocument {
  const lines = interleaveLines(base, extras)
  if (lines.length === 0) lines.push('type: meeting-transcript')
  const body = emptyBody ? '' : `${eol}${bodyLines.join(eol)}`
  return { lines, eol, body }
}

const prefixArb = fc.constantFrom(...PATH_PREFIXES)
const baseArb = fc.constantFrom(...BOOKKEEPING_BASES)
const caseMask = fc.array(fc.boolean(), { minLength: 9, maxLength: 9 })
const bookkeepingTuple = fc.tuple(prefixArb, baseArb, caseMask)
const bookkeepingVariant = bookkeepingTuple.map(formatBookkeeping)

const stemCharsArb = fc.array(fc.constantFrom(...SAFE_STEM_CHARS), { minLength: 1, maxLength: 16 })
const cleanStem = stemCharsArb.map(joinChars)

const driveTuple = fc.tuple(fc.constantFrom(...DRIVE_LETTERS), cleanStem)
const driveRelative = driveTuple.map(formatDriveRelative)

const nulTuple = fc.tuple(prefixArb, cleanStem, cleanStem)
const nulInjected = nulTuple.map(formatNulPath)

const traversalTuple = fc.tuple(fc.constantFrom(...TRAVERSAL_PREFIXES), cleanStem)
const traversalPath = traversalTuple.map(formatTraversal)

const unicodeMd = fc.fullUnicodeString({ maxLength: 32 }).map(appendMd)
const arbitraryInput = fc.oneof(
  fc.fullUnicodeString({ maxLength: 64 }),
  unicodeMd,
  bookkeepingVariant,
  driveRelative,
  nulInjected,
  traversalPath,
  fc.constantFrom(null, undefined, 0, false, '.md', 'dir/.md', '.', '..')
)

const keyCharsArb = fc.array(fc.constantFrom(...KEY_CHARS), { minLength: 1, maxLength: 12 })
const keyName = keyCharsArb.map(joinChars)
const scalarValue = fc.fullUnicodeString({ maxLength: 32 }).map(stripLineBreaks)
const kvPair = fc.tuple(keyName, scalarValue)
const kvLine = kvPair.map(formatKvLine)
const kvLines = fc.array(kvLine, { minLength: 1, maxLength: 8 })
const eolArb = fc.constantFrom(...EOLS)
const docTuple = fc.tuple(kvLines, eolArb, fc.boolean(), fc.fullUnicodeString({ maxLength: 64 }))
const meetingDocArb = docTuple.map(buildDoc)

const otherKey = keyName.filter(isNonConfidentialKey)
const otherPair = fc.tuple(otherKey, scalarValue)
const otherKvLine = otherPair.map(formatKvLine)
const otherLines = fc.array(otherKvLine, { minLength: 0, maxLength: 4 })
const confPair = fc.tuple(fc.constantFrom(...CONF_KEYS), fc.constantFrom(...CONF_VALUES))
const confKvLine = confPair.map(formatKvLine)
const confExtras = fc.array(fc.tuple(fc.integer({ min: 0, max: 16 }), confKvLine), { minLength: 0, maxLength: 5 })
const singleLineText = fc.fullUnicodeString({ maxLength: 24 }).map(stripLineBreaks)
const safeBodyLine = singleLineText.filter(isSafeBodyLine)
const safeBodyLines = fc.array(safeBodyLine, { minLength: 0, maxLength: 4 })
const confTuple = fc.tuple(otherLines, confExtras, eolArb, fc.boolean(), safeBodyLines)
const confDocArb = confTuple.map(buildConfDoc)

describe('meeting-path and meeting-document properties (I-PATH, I-DOC-RT, I-CONF-MONO)', () => {
  it('refuses case-variant bookkeeping names, Windows drive-relative prefixes, traversal, and NUL bytes', () => {
    expect(safeMeetingBasename('INDEX.MD')).toBeNull()
    expect(safeMeetingBasename('INDEX.md')).toBeNull()
    expect(safeMeetingBasename('readme.md')).toBeNull()
    expect(safeMeetingBasename('ReadMe.md')).toBeNull()
    expect(safeMeetingBasename('C:secret.md')).toBeNull()
    expect(safeMeetingBasename('d:meeting.md')).toBeNull()
    expect(safeMeetingBasename('.md')).toBeNull()

    console.log(`fast-check safeMeetingBasename seed=${SEED} numRuns=1000`)
    fc.assert(
      fc.property(
        bookkeepingVariant,
        driveRelative,
        nulInjected,
        arbitraryInput,
        (bookkeeping: string, driveRel: string, withNul: string, raw: unknown) => {
          if (safeMeetingBasename(bookkeeping) !== null) return false
          if (safeMeetingBasename(driveRel) !== null) return false
          if (safeMeetingBasename(withNul) !== null) return false

          const out = safeMeetingBasename(raw)
          if (out === null) return true
          if (!out.endsWith('.md') || !out.toLowerCase().endsWith('.md')) return false
          if (out.slice(0, -3).length === 0) return false
          if (out.includes('/') || out.includes('\\') || out.includes('\0')) return false
          if (out === '.' || out === '..') return false
          if (/^[a-z]:/i.test(out) || /[ .]$/.test(out)) return false
          return out.toLowerCase() !== 'index.md' && out.toLowerCase() !== 'readme.md'
        }
      ),
      { numRuns: 1000, seed: SEED }
    )
  })

  it('parse(serialize(doc)) round-trips arbitrary valid LF and CRLF meeting documents', () => {
    console.log(`fast-check meeting-document round-trip seed=${SEED} numRuns=1000`)
    fc.assert(
      fc.property(meetingDocArb, (doc: MeetingDocument) => {
        expect(parse(serialize(doc))).toEqual(doc)
      }),
      { numRuns: 1000, seed: SEED }
    )
  })

  it('hasMeetingFlag is fail-closed and monotonic under duplicate keys, casing, and setMeetingField', () => {
    console.log(`fast-check hasMeetingFlag monotonicity seed=${SEED} numRuns=1000`)
    fc.assert(
      fc.property(
        confDocArb,
        fc.integer({ min: 0, max: 16 }),
        fc.constantFrom(...CONF_TRUE_LINES),
        (doc: MeetingDocument, insertPos: number, trueLine: string) => {
          const enabled = serialize(setMeetingField(doc, 'confidential', 'true'))
          if (!hasMeetingFlag(enabled, 'confidential')) return false

          const cleared = serialize(setMeetingField(doc, 'confidential', null))
          if (hasMeetingFlag(cleared, 'confidential')) return false

          if (hasMeetingFlag(serialize(doc), 'confidential')) {
            const withAppendedFalse: MeetingDocument = { ...doc, lines: [...doc.lines, 'confidential: false'] }
            if (!hasMeetingFlag(serialize(withAppendedFalse), 'confidential')) return false
          }

          const idx = insertPos % (doc.lines.length + 1)
          const withTrue = [...doc.lines.slice(0, idx), trueLine, ...doc.lines.slice(idx)]
          const monotonicDoc: MeetingDocument = { ...doc, lines: [...withTrue, 'confidential: false'] }
          if (!hasMeetingFlag(serialize(monotonicDoc), 'confidential')) return false

          const fourDash = `---${doc.eol}${withTrue.join(doc.eol)}${doc.eol}----${doc.body}`
          if (parse(fourDash) !== null || hasMeetingFlag(fourDash, 'confidential')) return false

          const missingClose = `---${doc.eol}${withTrue.join(doc.eol)}${doc.body}`
          return parse(missingClose) === null && !hasMeetingFlag(missingClose, 'confidential')
        }
      ),
      { numRuns: 1000, seed: SEED }
    )
  })
})
