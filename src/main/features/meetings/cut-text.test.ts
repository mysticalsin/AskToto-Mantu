import { describe, expect, it } from 'vitest'
import { cleanTitle, yamlSafeTitle } from './transcript-document-format'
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
