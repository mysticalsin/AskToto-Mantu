import { describe, expect, it } from 'vitest'
import { countInvisibleChars, escapeInvisibleChars } from './invisible-chars.mjs'

const cp = (...points: number[]): string => String.fromCodePoint(...points)

describe('countInvisibleChars', () => {
  it.each([
    ['zero-width space', 0x200b],
    ['zero-width non-joiner', 0x200c],
    ['zero-width joiner', 0x200d],
    ['left-to-right mark', 0x200e],
    ['right-to-left mark', 0x200f],
    ['bidi embedding start', 0x202a],
    ['bidi override end', 0x202e],
    ['word joiner', 0x2060],
    ['invisible times', 0x2062],
    ['invisible plus', 0x2064],
    ['left-to-right isolate', 0x2066],
    ['pop directional isolate', 0x2069],
    ['byte order mark', 0xfeff],
    ['soft hyphen', 0x00ad],
    ['combining grapheme joiner', 0x034f],
    ['hangul choseong filler', 0x115f],
    ['hangul jungseong filler', 0x1160],
    ['hangul filler', 0x3164],
    ['halfwidth hangul filler', 0xffa0],
    ['line separator', 0x2028],
    ['paragraph separator', 0x2029],
    ['variation selector 1', 0xfe00],
    ['variation selector 16', 0xfe0f],
    ['tag block start', 0xe0000],
    ['tag latin small a', 0xe0061],
    ['tag block end', 0xe007f],
    ['variation selector 17', 0xe0100],
    ['variation selector 256', 0xe01ef]
  ])('counts %s', (_name, point) => {
    expect(countInvisibleChars(`a${cp(point)}b`)).toBe(1)
  })

  it('counts each occurrence, including adjacent ones and a leading BOM', () => {
    expect(countInvisibleChars(`${cp(0xfeff)}x${cp(0x202e, 0x200b)}y${cp(0xe0041, 0xe0042)}`)).toBe(5)
  })

  it('ignores ordinary text, other scripts, emoji and ASCII whitespace', () => {
    const plain = ['caf\u00E9', '\u4E2D\u6587', 'na\u00EFve', '\u{1F600}', 'tab\there\nline\r\n', ' \u00A0 ']
    for (const text of plain) expect(countInvisibleChars(text)).toBe(0)
    expect(countInvisibleChars(`${cp(0x2039)}x${cp(0x203a)}`)).toBe(0)
    expect(countInvisibleChars(cp(0xdfff, 0x2027, 0x202f, 0x2065, 0x206a, 0xe0080, 0xe00ff, 0xe01f0))).toBe(1)
  })

  it('counts a ZWJ emoji sequence and a variation-selector emoji as invisible characters', () => {
    expect(countInvisibleChars(`\u{1F469}${cp(0x200d)}\u{1F4BB}`)).toBe(1)
    expect(countInvisibleChars(`\u{1F399}${cp(0xfe0f)}`)).toBe(1)
  })

  it('returns zero for empty text and for text written with escapes', () => {
    expect(countInvisibleChars('')).toBe(0)
    expect(countInvisibleChars(String.raw`const s = '\u202E\u200B\uFEFF'`)).toBe(0)
  })
})

describe('escapeInvisibleChars', () => {
  it('replaces counted characters with visible escapes and leaves nothing to count', () => {
    const escaped = escapeInvisibleChars(`a${cp(0x202e)}b${cp(0x200b)}c${cp(0xe0041)}`)
    expect(escaped).toBe(String.raw`a\u202Eb\u200Bc\u{E0041}`)
    expect(countInvisibleChars(escaped)).toBe(0)
  })
})
