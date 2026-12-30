import { describe, expect, it } from 'vitest'
import { cleanTitle, slug, yamlSafeTitle } from './transcript-document-format'
import { sanitizeSpeakerName } from './transcript-format'

// A cut must never leave half of an emoji, and a Unicode line break must not survive into a one-line field.
const loneHighSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/

describe('cut and one-line text', () => {
  it('drops a whole emoji rather than half of it at the title limit', () => {
    const title = cleanTitle(`${'a'.repeat(99)}\u{1F600}`)
    expect(title).toBe('a'.repeat(99))
    expect(title).not.toMatch(loneHighSurrogate)
  })

  it('drops a whole emoji rather than half of it at the speaker name limit', () => {
    expect(sanitizeSpeakerName(`${'a'.repeat(79)}\u{1F600}`)).toBe('a'.repeat(79))
  })

  it.each(['\u2028', '\u2029', '\u0085'])('folds the line break %j in titles and names', (br) => {
    expect(cleanTitle(`North${br}wind`)).toBe('North wind')
    expect(sanitizeSpeakerName(`North${br}wind`)).toBe('North wind')
    expect(yamlSafeTitle(`North${br}wind`)).toBe('North wind')
  })
})

describe('a title in a file name', () => {
  it('keeps accented words whole, as plain letters', () => {
    expect(slug('\u00c9t\u00e9 \u00e0 Gen\u00e8ve: \u00e9valuation pr\u00e9liminaire')).toBe(
      'ete-a-geneve-evaluation-preliminaire'
    )
  })

  it('keeps other scripts readable, marks included, and stays short enough for a file name', () => {
    expect(slug('\u0411\u044e\u0434\u0436\u0435\u0442 \u0439\u043e\u0434')).toBe(
      '\u0431\u044e\u0434\u0436\u0435\u0442-\u0439\u043e\u0434'
    )
    expect(slug('\u30ac\u30a4\u30c9')).toBe('\u30ac\u30a4\u30c9')
    const long = slug('\u4f1a'.repeat(80))
    expect(long).toBe('\u4f1a'.repeat(40))
    expect(Buffer.byteLength(long)).toBe(120)
    expect(slug('!!!')).toBe('meeting')
  })
})
