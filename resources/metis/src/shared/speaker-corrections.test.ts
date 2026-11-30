import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { TRANSCRIPT_LINE_KEYS, TranscriptLineSchema, type TranscriptLine } from './transcript-line'
import {
  UNKNOWN_SPEAKER_NAME,
  applySpeakerCorrection,
  type SpeakerCorrectionOp,
  type SpeakerCorrectionState
} from './speaker-corrections'
import { isReservedSpeakerName } from './speaker-names'

function makeBaseState(): SpeakerCorrectionState {
  const lines: TranscriptLine[] = [
    { speaker: 'them', text: 'Welcome everyone.', t: 1_000, name: 'Speaker 1', utteranceId: 'utt-0001', revision: 1 },
    { speaker: 'them', text: 'Let us check Q4.', t: 2_000, name: 'Speaker 2', utteranceId: 'utt-0002', revision: 1 },
    { speaker: 'you', text: 'Sounds good.', t: 3_000, name: 'Tony', utteranceId: 'utt-0003', revision: 1 },
    { speaker: 'them', text: 'Follow up Friday.', t: 4_000, name: 'Speaker 1', utteranceId: 'utt-0004', revision: 1 },
    { speaker: 'them', text: 'Speaker 10 joined.', t: 5_000, name: 'Speaker 10', utteranceId: 'utt-0005', revision: 1 }
  ]
  return {
    lines,
    participants: ['Speaker 1', 'Speaker 2', 'Tony', 'Speaker 10'],
    recap: 'Speaker 1 opened the call while Speaker 10 listened. Speaker 2 proposed Friday.',
    summary: 'Key points from Speaker 1 and Speaker 2 (cc Speaker 10).',
    actionItems: [
      { owner: 'Speaker 1', text: 'Speaker 1 sends the deck to Speaker 2.' },
      { owner: 'Speaker 10', text: 'Speaker 10 reviews numbers.' }
    ],
    audit: []
  }
}

describe('applySpeakerCorrection canonical operations', () => {
  it('renames a speaker across lines, participants, recap, summary, actionItems, and appends audit', () => {
    const initial = makeBaseState()
    const snap = JSON.stringify(initial)
    const res = applySpeakerCorrection(initial, {
      kind: 'rename',
      from: 'Speaker 1',
      to: 'Ada Lovelace',
      atMs: 10_000
    })
    expect(JSON.stringify(initial)).toBe(snap)
    expect(res.ok).toBe(true)
    if (!res.ok) return

    expect(res.state.lines.map((l) => l.name)).toEqual([
      'Ada Lovelace',
      'Speaker 2',
      'Tony',
      'Ada Lovelace',
      'Speaker 10'
    ])
    expect(res.state.lines.map((l) => l.speaker)).toEqual(['them', 'them', 'you', 'them', 'them'])
    expect(res.state.lines[0].nameState).toBe('corrected-by-user')
    expect(res.state.participants).toEqual(['Ada Lovelace', 'Speaker 2', 'Tony', 'Speaker 10'])
    // Must not corrupt "Speaker 10" when renaming "Speaker 1"!
    expect(res.state.recap).toBe('Ada Lovelace opened the call while Speaker 10 listened. Speaker 2 proposed Friday.')
    expect(res.state.summary).toBe('Key points from Ada Lovelace and Speaker 2 (cc Speaker 10).')
    expect(res.state.actionItems).toEqual([
      { owner: 'Ada Lovelace', text: 'Ada Lovelace sends the deck to Speaker 2.' },
      { owner: 'Speaker 10', text: 'Speaker 10 reviews numbers.' }
    ])
    expect(res.state.audit).toEqual([
      {
        op: { kind: 'rename', from: 'Speaker 1', to: 'Ada Lovelace', atMs: 10_000 },
        atMs: 10_000,
        affectedLines: 2
      }
    ])
    for (const line of res.state.lines) {
      expect(TranscriptLineSchema.safeParse(line).success).toBe(true)
      expect(Object.keys(line).every((k) => TRANSCRIPT_LINE_KEYS.has(k))).toBe(true)
    }
  })

  it('does not corrupt substrings inside words when renaming short names like Al', () => {
    const state: SpeakerCorrectionState = {
      lines: [{ speaker: 'them', text: 'Hi', t: 100, name: 'Al' }],
      participants: ['Al', 'Alex'],
      recap: 'Al agreed. Also, Alex and Alan thanked (Al) for Al’s note.',
      summary: 'Al led; Alex assisted.',
      actionItems: [{ owner: 'Al', text: 'Al aligns with Alex.' }]
    }
    const res = applySpeakerCorrection(state, { kind: 'rename', from: 'Al', to: 'Albert', atMs: 500 })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.state.recap).toBe('Albert agreed. Also, Alex and Alan thanked (Albert) for Albert’s note.')
    expect(res.state.actionItems[0]).toEqual({ owner: 'Albert', text: 'Albert aligns with Alex.' })
  })

  it('rejects empty or reserved operator names across rename, merge, split, and reassign', () => {
    const initial = makeBaseState()
    for (const bad of ['', '   ', '__operator__', '__OPERATOR__', '__\u043eperator__', '--operator--']) {
      expect(applySpeakerCorrection(initial, { kind: 'rename', from: 'Speaker 1', to: bad, atMs: 1 }).ok).toBe(false)
      expect(applySpeakerCorrection(initial, { kind: 'merge', sources: ['Speaker 1'], target: bad, atMs: 1 }).ok).toBe(
        false
      )
      expect(applySpeakerCorrection(initial, { kind: 'split', lineIds: [0], newName: bad, atMs: 1 }).ok).toBe(false)
      expect(applySpeakerCorrection(initial, { kind: 'reassign', lineId: 0, to: bad, atMs: 1 }).ok).toBe(false)
    }
  })

  it('merges multiple source speakers into target and deduplicates participants case-insensitively', () => {
    const initial = makeBaseState()
    const res = applySpeakerCorrection(initial, {
      kind: 'merge',
      sources: ['Speaker 1', 'Speaker 2'],
      target: 'Grace Hopper',
      atMs: 20_000
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.state.lines.map((l) => l.name)).toEqual([
      'Grace Hopper',
      'Grace Hopper',
      'Tony',
      'Grace Hopper',
      'Speaker 10'
    ])
    expect(res.state.participants).toEqual(['Grace Hopper', 'Tony', 'Speaker 10'])
    expect(res.state.recap).toBe(
      'Grace Hopper opened the call while Speaker 10 listened. Grace Hopper proposed Friday.'
    )
    expect(res.state.actionItems[0]).toEqual({
      owner: 'Grace Hopper',
      text: 'Grace Hopper sends the deck to Grace Hopper.'
    })
    expect(res.state.audit).toHaveLength(1)
    expect(res.state.audit[0].affectedLines).toBe(3)
  })

  it('splits only targeted lineIds onto newName while keeping other lines of the original speaker intact', () => {
    const initial = makeBaseState()
    const res = applySpeakerCorrection(initial, {
      kind: 'split',
      lineIds: ['utt-0004'],
      newName: 'Alan Turing',
      atMs: 30_000
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.state.lines.map((l) => l.name)).toEqual(['Speaker 1', 'Speaker 2', 'Tony', 'Alan Turing', 'Speaker 10'])
    expect(res.state.participants).toContain('Speaker 1')
    expect(res.state.participants).toContain('Alan Turing')
    expect(res.state.recap).toContain('Speaker 1 opened the call')
    expect(res.state.audit[0].affectedLines).toBe(1)
  })

  it('inserts literal $ patterns in target names across recap, summary, and actionItems', () => {
    const state: SpeakerCorrectionState = {
      lines: [{ speaker: 'them', text: 'Hi', t: 1_000, name: 'Speaker 1', utteranceId: 'utt-1' }],
      participants: ['Speaker 1'],
      recap: 'Speaker 1 owns the follow-up.',
      summary: 'Approved by Speaker 1.',
      actionItems: [{ owner: 'Speaker 1', text: 'Speaker 1 shares notes.' }]
    }
    const res = applySpeakerCorrection(state, {
      kind: 'rename',
      from: 'Speaker 1',
      to: 'Ada $& Lovelace',
      atMs: 2_000
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.state.recap).toBe('Ada $& Lovelace owns the follow-up.')
    expect(res.state.summary).toBe('Approved by Ada $& Lovelace.')
    expect(res.state.actionItems).toEqual([{ owner: 'Ada $& Lovelace', text: 'Ada $& Lovelace shares notes.' }])
  })

  it('rewrites recap, summary, and actionItems when line-scoped ops remove a speaker last line', () => {
    const twoLine: SpeakerCorrectionState = {
      lines: [
        { speaker: 'them', text: 'Hello.', t: 1_000, name: 'Speaker 1', utteranceId: 'utt-a' },
        { speaker: 'them', text: 'Friday works.', t: 2_000, name: 'Speaker 2', utteranceId: 'utt-b' }
      ],
      participants: ['Speaker 1', 'Speaker 2'],
      recap: 'Speaker 2 proposed Friday.',
      summary: 'Decision by Speaker 2.',
      actionItems: [{ owner: 'Speaker 2', text: 'Speaker 2 sends the deck.' }]
    }
    const reassigned = applySpeakerCorrection(twoLine, {
      kind: 'reassign',
      lineId: 'utt-b',
      to: 'Nia Quill',
      atMs: 5_000
    })
    expect(reassigned.ok).toBe(true)
    if (!reassigned.ok) return
    expect(reassigned.state.participants).toEqual(['Speaker 1', 'Nia Quill'])
    expect(reassigned.state.recap).toBe('Nia Quill proposed Friday.')
    expect(reassigned.state.summary).toBe('Decision by Nia Quill.')
    expect(reassigned.state.actionItems).toEqual([{ owner: 'Nia Quill', text: 'Nia Quill sends the deck.' }])

    const splitAll = applySpeakerCorrection(twoLine, {
      kind: 'split',
      lineIds: ['utt-b'],
      newName: 'Pat Lee',
      atMs: 6_000
    })
    expect(splitAll.ok).toBe(true)
    if (!splitAll.ok) return
    expect(splitAll.state.recap).toBe('Pat Lee proposed Friday.')
    expect(splitAll.state.actionItems).toEqual([{ owner: 'Pat Lee', text: 'Pat Lee sends the deck.' }])

    const markedUnknown = applySpeakerCorrection(twoLine, {
      kind: 'mark-unknown',
      target: { lineIds: ['utt-b'] },
      atMs: 7_000
    })
    expect(markedUnknown.ok).toBe(true)
    if (!markedUnknown.ok) return
    expect(markedUnknown.state.recap).toBe('Unknown speaker proposed Friday.')
    expect(markedUnknown.state.actionItems).toEqual([
      { owner: 'Unknown speaker', text: 'Unknown speaker sends the deck.' }
    ])
  })

  it('reassigns a single line by index or utteranceId without mutating line.speaker', () => {
    const initial = makeBaseState()
    const res = applySpeakerCorrection(initial, {
      kind: 'reassign',
      lineId: 1,
      to: 'Nia Quill',
      atMs: 40_000
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.state.lines[1].name).toBe('Nia Quill')
    expect(res.state.lines[1].speaker).toBe('them')
    expect(res.state.participants).toContain('Nia Quill')
    expect(res.state.participants).not.toContain('Speaker 2')
    expect(res.state.audit[0].affectedLines).toBe(1)
  })

  it('marks speaker or lineIds as Unknown speaker, excludes Unknown speaker from participants, and preserves channel enum', () => {
    expect(UNKNOWN_SPEAKER_NAME).toBe('Unknown speaker')
    const initial = makeBaseState()
    const bySpeaker = applySpeakerCorrection(initial, {
      kind: 'mark-unknown',
      target: { speaker: 'Speaker 2' },
      atMs: 50_000
    })
    expect(bySpeaker.ok).toBe(true)
    if (!bySpeaker.ok) return
    expect(bySpeaker.state.lines[1].name).toBe('Unknown speaker')
    expect(bySpeaker.state.lines[1].speaker).toBe('them')
    expect(bySpeaker.state.participants).not.toContain('Speaker 2')
    expect(bySpeaker.state.participants).not.toContain('Unknown speaker')
    expect(bySpeaker.state.recap).toContain('Unknown speaker proposed Friday.')

    const byIds = applySpeakerCorrection(bySpeaker.state, {
      kind: 'mark-unknown',
      target: { lineIds: [0, 'utt-0003'] },
      atMs: 60_000
    })
    expect(byIds.ok).toBe(true)
    if (!byIds.ok) return
    expect(byIds.state.lines[0].name).toBe('Unknown speaker')
    expect(byIds.state.lines[2].name).toBe('Unknown speaker')
    expect(byIds.state.lines[2].speaker).toBe('you')
    expect(byIds.state.audit).toHaveLength(2)
  })
})

describe('applySpeakerCorrection fast-check invariants', () => {
  const speakerPool = ['Speaker 1', 'Speaker 2', 'Speaker 3', 'Ada', 'Grace', 'Al', 'Tony']
  const candidatePool = [...speakerPool, 'Nia', '__operator__', '   ', '--operator--']

  const lineArb = fc
    .tuple(
      fc.constantFrom<'them' | 'you' | 'unknown'>('them', 'you', 'unknown'),
      fc.constantFrom('Hello team.', 'Budget approved.', 'Next Tuesday.'),
      fc.integer({ min: 0, max: 100_000 }),
      fc.option(fc.constantFrom(...speakerPool), { nil: undefined }),
      fc.boolean()
    )
    .map(([speaker, text, t, name, provisional]) => ({
      speaker,
      text,
      t,
      ...(name ? { name } : {}),
      ...(provisional ? { provisional: true } : {})
    }))

  const opArb: fc.Arbitrary<SpeakerCorrectionOp> = fc.oneof(
    fc
      .tuple(fc.constantFrom(...speakerPool), fc.constantFrom(...candidatePool), fc.integer({ min: 1, max: 99_999 }))
      .map(([from, to, atMs]) => ({ kind: 'rename' as const, from, to, atMs })),
    fc
      .tuple(
        fc.subarray(speakerPool, { minLength: 1, maxLength: 3 }),
        fc.constantFrom(...candidatePool),
        fc.integer({ min: 1, max: 99_999 })
      )
      .map(([sources, target, atMs]) => ({ kind: 'merge' as const, sources, target, atMs })),
    fc
      .tuple(
        fc.array(fc.integer({ min: 0, max: 7 }), { minLength: 1, maxLength: 3 }),
        fc.constantFrom(...candidatePool),
        fc.integer({ min: 1, max: 99_999 })
      )
      .map(([lineIds, newName, atMs]) => ({ kind: 'split' as const, lineIds, newName, atMs })),
    fc
      .tuple(fc.integer({ min: 0, max: 7 }), fc.constantFrom(...candidatePool), fc.integer({ min: 1, max: 99_999 }))
      .map(([lineId, to, atMs]) => ({ kind: 'reassign' as const, lineId, to, atMs })),
    fc
      .tuple(fc.constantFrom(...speakerPool), fc.integer({ min: 1, max: 99_999 }))
      .map(([speaker, atMs]) => ({ kind: 'mark-unknown' as const, target: { speaker }, atMs }))
  )

  function distinctNonProvisionalNames(lines: readonly TranscriptLine[]): Set<string> {
    const out = new Set<string>()
    for (const line of lines) {
      if (line.provisional) continue
      const n = line.name?.trim()
      if (n) out.add(n)
    }
    return out
  }

  it('preserves immutability, channel enum, rename completeness, reserved-name refusal, and merge monotonicity', () => {
    fc.assert(
      fc.property(
        fc.array(lineArb, { minLength: 1, maxLength: 8 }),
        fc.subarray(speakerPool, { minLength: 0, maxLength: 5 }),
        opArb,
        (lines, participants, op) => {
          const state: SpeakerCorrectionState = {
            lines,
            participants,
            recap: `${participants.join(' and ')} discussed Q4.`,
            summary: `Summary: ${participants.join(', ')}.`,
            actionItems: participants.map((owner) => ({ owner, text: `${owner} follows up.` })),
            audit: []
          }
          const beforeJson = JSON.stringify(state)
          const beforeDistinct = distinctNonProvisionalNames(lines).size
          const res = applySpeakerCorrection(state, op)

          // 1. Pure immutability: input state is never mutated.
          expect(JSON.stringify(state)).toBe(beforeJson)

          if (!res.ok) return

          // 2. Channel enum invariant: line.speaker is identical on every line.
          expect(res.state.lines.map((l) => l.speaker)).toEqual(lines.map((l) => l.speaker))

          // Never writes a reserved operator name anywhere.
          for (const line of res.state.lines) {
            if (line.name) expect(isReservedSpeakerName(line.name)).toBe(false)
            expect(Object.keys(line).every((k) => TRANSCRIPT_LINE_KEYS.has(k))).toBe(true)
          }
          for (const p of res.state.participants) {
            expect(isReservedSpeakerName(p)).toBe(false)
            expect(p).not.toBe(UNKNOWN_SPEAKER_NAME)
          }

          // Audit entry appended.
          expect(res.state.audit).toHaveLength(1)
          expect(res.state.audit[0].atMs).toBe(op.atMs)

          // 3. rename(A -> B) leaves zero occurrences of A on non-provisional lines when A !== B.
          if (op.kind === 'rename' && op.from.trim() !== op.to.trim()) {
            for (const line of res.state.lines) {
              if (!line.provisional) expect(line.name?.trim()).not.toBe(op.from.trim())
            }
          }

          // 4. merge(sources -> target) reduces/preserves distinct speaker count monotonically.
          if (op.kind === 'merge') {
            const afterDistinct = distinctNonProvisionalNames(res.state.lines).size
            expect(afterDistinct).toBeLessThanOrEqual(beforeDistinct)
          }
        }
      ),
      { seed: 20261129, numRuns: 300 }
    )
  })
})
