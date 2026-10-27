/**
 * Detector for literal invisible, bidirectional-control and format characters ("Trojan Source").
 *
 * Such characters make source render differently from how it executes. Write them as escapes
 * (for example a six-character backslash-u sequence) so the byte stream stays reviewable.
 * This file is deliberately pure ASCII: every code point is built from escapes.
 */

// Cf (format: ZWSP/ZWJ/bidi marks and isolates, word joiner, BOM, ...), the tag block, variation
// selectors, and the invisible fillers and separators that are not in Cf.
const INVISIBLE_PATTERN = new RegExp(
  [
    '\\p{Cf}',
    '[\\u{E0000}-\\u{E007F}]',
    '[\\u{FE00}-\\u{FE0F}]',
    '[\\u{E0100}-\\u{E01EF}]',
    '[\\u{00AD}\\u{034F}\\u{115F}\\u{1160}\\u{3164}\\u{FFA0}\\u{2028}\\u{2029}]'
  ].join('|'),
  'gu'
)

/**
 * @param {string} text Source text.
 * @returns {number} Number of invisible, bidi or format code points in the text.
 */
export function countInvisibleChars(text) {
  return text.match(INVISIBLE_PATTERN)?.length ?? 0
}

/**
 * @param {string} text Source text.
 * @returns {string} The text with every counted code point replaced by a visible escape.
 */
export function escapeInvisibleChars(text) {
  return text.replace(INVISIBLE_PATTERN, (char) => {
    const hex = /** @type {number} */ (char.codePointAt(0))
      .toString(16)
      .toUpperCase()
    return hex.length <= 4 ? `\\u${hex.padStart(4, '0')}` : `\\u{${hex}}`
  })
}
