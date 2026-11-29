import fc from 'fast-check'
import { describe, it } from 'vitest'
import type { SaveMeeting } from '@shared/ipc'
import { buildDraftTranscriptDocument } from './draft-transcript-document'
import { parse, readMeetingFields } from './meeting-document'
import { buildMeetingSaveDocument } from './meeting-save-document'
import { cleanTitle, yamlSafeTitle } from './transcript-document-format'

/** Fixed so a CI failure reprints the same counterexample. Logged once per property. */
const SEED = 20261129
const STARTED = 1_700_000_000_000

const BREAKS = ['\r', '\n', '\r\n', '\u0085', '\u2028', '\u2029'] as const
const UNSAFE_LINE_BREAK = /[\r\u0085\u2028\u2029]/

const hostileToken = fc.oneof(
  fc.constantFrom(...BREAKS),
  fc.constantFrom('"', '\\', '[', ']', ',', ':', '#'),
  fc.string({ maxLength: 16 })
)
const hostileString = fc.array(hostileToken, { minLength: 1, maxLength: 6 }).map((parts) => parts.join(''))

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i++
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

describe('meeting YAML frontmatter and title properties (P16, I8)', () => {
  it('never injects frontmatter keys or raw YAML line breaks via title, mode, participants or tags', () => {
    console.log(`fast-check meeting-save-document seed=${SEED} numRuns=500`)
    fc.assert(
      fc.property(
        hostileString,
        hostileString,
        hostileString,
        hostileString,
        fc.constantFrom(...BREAKS),
        (t, m, p, g, br) => {
        const injectedParticipant = `${p}]${br}injected: yes`
        const injectedTag = `${g}]${br}injected: yes`
        const injectedTitle = `${t}${br}injected: yes`
        const injectedMode = `${m}${br}injected: yes`
        const meeting: SaveMeeting = {
          title: injectedTitle,
          mode: injectedMode,
          startedAt: STARTED,
          lines: [{ speaker: injectedParticipant, text: 'hello', t: STARTED }],
          recap: ''
        }

        const saved = buildMeetingSaveDocument({
          meeting,
          title: injectedTitle,
          mode: injectedMode,
          started: STARTED,
          durationMin: 12,
          participants: [injectedParticipant],
          tags: [injectedTag],
          summaryOnly: false,
          transcript: ''
        })
        const savedParsed = parse(saved)
        if (!savedParsed) return false
        if (savedParsed.lines.some((line) => UNSAFE_LINE_BREAK.test(line))) return false
        const savedFields = readMeetingFields(saved)
        if (savedFields.injected !== undefined) return false

        const draft = buildDraftTranscriptDocument(meeting, STARTED, injectedTitle, '')
        const draftParsed = parse(draft)
        if (!draftParsed) return false
        if (draftParsed.lines.some((line) => UNSAFE_LINE_BREAK.test(line))) return false
        const draftFields = readMeetingFields(draft)
        if (draftFields.injected !== undefined) return false

        return !UNSAFE_LINE_BREAK.test(yamlSafeTitle(injectedTitle))
      }),
      { numRuns: 500, seed: SEED }
    )
  })

  it('cleanTitle strips Unicode line breaks and never splits a surrogate pair at the 100-unit cap (I8)', () => {
    console.log(`fast-check cleanTitle seed=${SEED} numRuns=1000`)
    const astral = fc.integer({ min: 0x1f300, max: 0x1f64f }).map((cp) => String.fromCodePoint(cp))
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 140 }), astral, fc.constantFrom(...BREAKS), (raw, emoji, br) => {
        const out = cleanTitle(raw)
        if (out.length > 100) return false
        if (UNSAFE_LINE_BREAK.test(out)) return false
        if (!hasLoneSurrogate(raw) && hasLoneSurrogate(out)) return false
        const boundary = `${'a'.repeat(99)}${emoji}`
        const cut = cleanTitle(boundary)
        if (hasLoneSurrogate(cut)) return false
        return !UNSAFE_LINE_BREAK.test(cleanTitle(`head${br}tail`))
      }),
      { numRuns: 1000, seed: SEED }
    )
  })
})
