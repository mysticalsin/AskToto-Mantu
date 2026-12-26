import fc from 'fast-check'
import { describe, it } from 'vitest'
import type { SaveMeeting } from '@shared/ipc'
import { readMeetingFields } from './meeting-document'
import { buildMeetingSaveDocument } from './meeting-save-document'

/** Fixed so a CI failure reprints the same counterexample. Logged once per property. */
const SEED = 20261129
const STARTED = 1_700_000_000_000

const lineBreak = fc.constantFrom('\r', '\n', '\r\n', '\u0085', '\u2028', '\u2029')
const payloadText = fc
  .array(
    fc.oneof(
      fc.string({ maxLength: 12 }),
      lineBreak,
      fc.constantFrom('"', '\\', 'injected: yes', 'status: hijacked', ']', '[')
    ),
    { minLength: 1, maxLength: 6 }
  )
  .map((parts) => parts.join(''))

const nonFiniteDuration = fc.oneof(
  fc.constant(Number.NaN),
  fc.constant(Number.POSITIVE_INFINITY),
  fc.constant(Number.NEGATIVE_INFINITY),
  lineBreak.map((br) => `12${br}injected: yes` as unknown as number)
)

describe('buildMeetingSaveDocument properties (P16)', () => {
  it('folds CR, NEL, U+2028, U+2029 and LF out of every frontmatter field including participants', () => {
    console.log(`fast-check buildMeetingSaveDocument seed=${SEED} numRuns=1000`)
    fc.assert(
      fc.property(
        payloadText,
        payloadText,
        fc.array(payloadText, { minLength: 1, maxLength: 4 }),
        fc.array(payloadText, { maxLength: 4 }),
        fc.oneof(fc.integer({ min: 0, max: 600 }), nonFiniteDuration),
        (title, mode, participants, tags, durationMin) => {
          const meeting: SaveMeeting = { title, mode, startedAt: STARTED, lines: [], recap: '' }
          const doc = buildMeetingSaveDocument({
            meeting,
            title,
            mode,
            started: STARTED,
            durationMin,
            participants,
            tags,
            summaryOnly: false,
            transcript: ''
          })
          const frontmatterEnd = doc.indexOf('\n---\n', 4)
          if (frontmatterEnd < 0) return false
          const frontmatter = doc.slice(0, frontmatterEnd + 5)
          if (/[\r\u0085\u2028\u2029]/.test(frontmatter)) return false
          const fields = readMeetingFields(doc)
          if (fields.injected !== undefined) return false
          if (fields.status !== 'ready-for-followup') return false
          return doc.split('\n').filter((line) => line.startsWith('# ')).length === 1
        }
      ),
      { numRuns: 1000, seed: SEED }
    )
  })
})
