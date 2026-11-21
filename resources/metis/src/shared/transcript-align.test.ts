import { describe, it, expect } from 'vitest'
import type { TranscriptLine } from './ipc'
import { applySpeakerNames, clusterNamePairsFromAlignment, parseTeamsVtt, type VttEntry } from './transcript-align'

const T0 = 1_700_000_000_000

const line = (speaker: TranscriptLine['speaker'], text: string, secondsIn: number): TranscriptLine => ({
  speaker,
  text,
  t: T0 + secondsIn * 1000
})

// Entries use the SAME absolute time base as `line` above — main/graph-transcript.ts shifts parseTeamsVtt's
// cue-relative seconds onto this base before calling applySpeakerNames (see its own doc comment).
const entry = (name: string, text: string, secondsIn: number): VttEntry => ({
  name,
  text,
  tSec: T0 / 1000 + secondsIn
})

describe('applySpeakerNames', () => {
  it('assigns a name on an exact text + time match', () => {
    const lines = [line('them', "Let's lock the Q3 roadmap today", 10)]
    const entries = [entry('Alice Johnson', "Let's lock the Q3 roadmap today", 10)]
    const { lines: out, named } = applySpeakerNames(lines, entries)
    expect(named).toBe(1)
    expect(out[0].name).toBe('Alice Johnson')
    expect(out[0].speaker).toBe('them') // side is never touched
  })

  it('assigns a name on a partial token overlap above threshold', () => {
    const lines = [line('them', 'yeah I think we should ship in Q3 honestly', 20)]
    // Same gist, different phrasing/segmentation (independent ASR engines) — enough shared tokens to
    // clear the 0.5 Jaccard threshold even though the wording isn't identical.
    const entries = [entry('Bob Smith', 'I think we should ship in Q3', 21)]
    const { lines: out, named } = applySpeakerNames(lines, entries)
    expect(named).toBe(1)
    expect(out[0].name).toBe('Bob Smith')
  })

  it('leaves a line completely untouched when nothing clears the threshold or time window', () => {
    const lines = [line('them', 'completely unrelated remark about lunch', 5)]
    const entries = [
      entry('Alice Johnson', 'the quarterly numbers look strong', 5), // same time, no text overlap
      entry('Bob Smith', 'completely unrelated remark about lunch', 500) // same text, way outside window
    ]
    const { lines: out, named } = applySpeakerNames(lines, entries)
    expect(named).toBe(0)
    expect(out[0]).toEqual(lines[0]) // untouched
    expect('name' in out[0]).toBe(false) // not even a `name: undefined` key added
  })

  it('assigns the operator display name to every "you" line when provided, without text matching', () => {
    const lines = [line('you', 'so where are we on pricing', 0)]
    // No matching entry at all — proves operatorName short-circuits matching rather than depending on it.
    const { lines: out, named } = applySpeakerNames(lines, [], { operatorName: 'Metis Maintainers' })
    expect(named).toBe(1)
    expect(out[0].name).toBe('Metis Maintainers')
    expect(out[0].speaker).toBe('you')
  })

  it('falls back to text matching for "you" lines when no operator name is given', () => {
    const lines = [line('you', 'so where are we on pricing', 0)]
    const entries = [entry('Metis Maintainers', 'so where are we on pricing', 0)]
    const { lines: out, named } = applySpeakerNames(lines, entries)
    expect(named).toBe(1)
    expect(out[0].name).toBe('Metis Maintainers')
  })

  it('never assigns a blank/untagged cue name even on a perfect text match', () => {
    const lines = [line('them', 'no speaker tag on this one', 0)]
    const entries = [entry('', 'no speaker tag on this one', 0)]
    const { lines: out, named } = applySpeakerNames(lines, entries)
    expect(named).toBe(0)
    expect('name' in out[0]).toBe(false)
  })

  it('returns empty/untouched output for empty inputs', () => {
    expect(applySpeakerNames([], [])).toEqual({ lines: [], named: 0 })
    const lines = [line('them', 'hello', 0)]
    expect(applySpeakerNames(lines, [])).toEqual({ lines, named: 0 })
  })

  it.each([
    'you',
    'them',
    'unknown'
  ] as const)('preserves an established %s name over automatic account or VTT suggestions (MQA-308)', (speaker) => {
    const lines = [{ ...line(speaker, 'I will send the report tomorrow', 10), name: 'Confirmed person' }]
    const entries = [entry('Other person', 'I will send the report tomorrow', 10)]
    const result = applySpeakerNames(lines, entries, { operatorName: 'Account owner' })
    expect(result).toEqual({ lines, named: 0 })
    expect(result.lines[0]).toBe(lines[0])
  })

  it.each([
    'Yes.',
    'Thank you.',
    'Oui oui oui.'
  ])('does not infer an identity from the short acknowledgement %s', (text) => {
    const lines = [{ ...line('them', text, 10), name: 'Speaker 1' }]
    expect(applySpeakerNames(lines, [entry('Alice', text, 10)])).toEqual({ lines, named: 0 })
  })

  it('rejects equal matches from different people regardless of cue ordering', () => {
    const lines = [{ ...line('them', 'We should send the report tomorrow', 10), name: 'Speaker 1' }]
    const entries = [
      entry('Alice', 'We should send the report tomorrow', 9),
      entry('Bob', 'We should send the report tomorrow', 11)
    ]
    expect(applySpeakerNames(lines, entries)).toEqual({ lines, named: 0 })
    expect(applySpeakerNames(lines, [...entries].reverse())).toEqual({ lines, named: 0 })
  })

  it('rejects competing qualifying names instead of choosing the slightly better text match', () => {
    const lines = [line('them', 'We should send the report tomorrow', 10)]
    const entries = [
      entry('Alice', 'We should send the report tomorrow', 9),
      entry('Bob', 'We should send the report today', 11)
    ]
    expect(applySpeakerNames(lines, entries)).toEqual({ lines, named: 0 })
  })

  it('does not assign a reserved operator display name from a Teams cue', () => {
    const text = 'We should send the report tomorrow'
    const lines = [{ ...line('them', text, 10), name: 'Speaker 1' }]
    for (const name of ['__operator__', '__OPERATOR__', ' __operator__ ', '__operator__\u200b', '__\u043eperator__']) {
      expect(applySpeakerNames(lines, [entry(name, text, 10)]), name).toEqual({ lines, named: 0 })
    }
  })

  it('does not label a you line with the reserved operator key', () => {
    const lines = [line('you', 'so where are we on pricing', 0)]
    expect(applySpeakerNames(lines, [], { operatorName: '__operator__' })).toEqual({ lines, named: 0 })
    expect(applySpeakerNames(lines, [], { operatorName: ' __OPERATOR__\u200b' })).toEqual({ lines, named: 0 })
  })

  it('keeps a real Teams name when another cue uses the reserved operator key', () => {
    const text = 'We should send the report tomorrow'
    const lines = [{ ...line('them', text, 10), name: 'Speaker 1' }]
    expect(applySpeakerNames(lines, [entry('__operator__', text, 9), entry('Alice', text, 11)])).toEqual({
      lines: [{ ...lines[0], name: 'Alice', nameState: 'suggestion' }],
      named: 1
    })
  })

  it('resolves an anonymous cluster when repeated qualifying cues agree on one person', () => {
    const lines = [{ ...line('them', 'We should send the report tomorrow', 10), name: 'Speaker 1' }]
    const entries = [
      entry('Alice', 'We should send the report tomorrow', 9),
      entry('Alice', 'We should send the report', 11),
      entry('Bob', 'The client meeting has ended', 12)
    ]
    expect(applySpeakerNames(lines, entries)).toEqual({
      lines: [{ ...lines[0], name: 'Alice', nameState: 'suggestion' }],
      named: 1
    })
  })
})

// Speaker Intelligence P2 (§3.4) — the pure diff behind the Teams-VTT auto-enrollment flywheel.
describe('clusterNamePairsFromAlignment', () => {
  const withName = (l: TranscriptLine, name: string): TranscriptLine => ({ ...l, name })

  it('pairs a THEM line whose live cluster label got resolved to a real name', () => {
    const before = [line('them', "Let's lock the Q3 roadmap", 10)]
    before[0] = withName(before[0], 'Speaker 1')
    const after = [withName(before[0], 'Alice Johnson')]
    expect(clusterNamePairsFromAlignment(before, after)).toEqual([{ clusterLabel: 'Speaker 1', name: 'Alice Johnson' }])
  })

  it('ignores a "you" line even if it somehow carried a Speaker-N-shaped name', () => {
    const before = [withName(line('you', 'so about pricing', 0), 'Speaker 1')]
    const after = [withName(before[0], 'Metis Maintainers')]
    expect(clusterNamePairsFromAlignment(before, after)).toEqual([])
  })

  it('ignores a THEM line with no pre-existing cluster label (never lived through live clustering)', () => {
    const before = [line('them', 'hello there', 0)]
    const after = [withName(before[0], 'Alice Johnson')]
    expect(clusterNamePairsFromAlignment(before, after)).toEqual([])
  })

  it('ignores a name that does not look like a live session cluster label', () => {
    const before = [withName(line('them', 'hello there', 0), 'Alice Johnson')] // already named, not a cluster
    const after = [withName(before[0], 'Bob Smith')]
    expect(clusterNamePairsFromAlignment(before, after)).toEqual([])
  })

  it('ignores a line VTT alignment left untouched (name unchanged)', () => {
    const before = [withName(line('them', 'hello there', 0), 'Speaker 1')]
    const after = [before[0]] // applySpeakerNames found no match — line returned as-is
    expect(clusterNamePairsFromAlignment(before, after)).toEqual([])
  })

  it('deduplicates by cluster label when resolved names agree across many lines', () => {
    const before = [
      withName(line('them', 'first', 0), 'Speaker 1'),
      withName(line('them', 'second', 1), 'Speaker 1'),
      withName(line('them', 'third', 2), 'Speaker 1')
    ]
    const after = [
      withName(before[0], 'Alice Johnson'),
      withName(before[1], 'Alice Johnson'),
      withName(before[2], 'Alice Johnson')
    ]
    expect(clusterNamePairsFromAlignment(before, after)).toEqual([{ clusterLabel: 'Speaker 1', name: 'Alice Johnson' }])
  })

  it('rejects conflicted clusters without discarding an independent unambiguous cluster', () => {
    const before = [
      withName(line('them', 'First utterance', 0), 'Speaker 1'),
      withName(line('them', 'Second utterance', 1), 'Speaker 1'),
      withName(line('them', 'Third utterance', 2), 'Speaker 1'),
      withName(line('them', 'Independent utterance', 3), 'Speaker 2')
    ]
    const after = [
      withName(before[0], 'Alice'),
      withName(before[1], 'Bob'),
      withName(before[2], 'Alice'),
      withName(before[3], 'Cahê')
    ]
    expect(clusterNamePairsFromAlignment(before, after)).toEqual([{ clusterLabel: 'Speaker 2', name: 'Cahê' }])
    expect(clusterNamePairsFromAlignment([...before].reverse(), [...after].reverse())).toEqual([
      { clusterLabel: 'Speaker 2', name: 'Cahê' }
    ])
  })

  it('does not suggest a voiceprint for a reserved operator display name', () => {
    const before = [withName(line('them', 'An utterance with enough words', 0), 'Speaker 1')]
    for (const name of ['__operator__', '__OPERATOR__', ' __operator__ ', '__operator__\u200b', '__\u043eperator__']) {
      expect(clusterNamePairsFromAlignment(before, [withName(before[0], name)]), name).toEqual([])
    }
  })

  it('still suggests an agreed real name when another line tried the reserved key', () => {
    const before = [
      withName(line('them', 'First utterance today', 0), 'Speaker 1'),
      withName(line('them', 'Second utterance today', 1), 'Speaker 1')
    ]
    const after = [withName(before[0], '__operator__'), withName(before[1], 'Alice')]
    expect(clusterNamePairsFromAlignment(before, after)).toEqual([{ clusterLabel: 'Speaker 1', name: 'Alice' }])
  })

  it.each([
    ' ',
    'Speaker 2'
  ])('never enrolls a blank or still-anonymous resolved label (%s) as a real person', (name) => {
    const before = [withName(line('them', 'An utterance', 0), 'Speaker 1')]
    expect(clusterNamePairsFromAlignment(before, [withName(before[0], name)])).toEqual([])
  })

  it('handles multiple distinct clusters resolved in the same meeting', () => {
    const before = [withName(line('them', 'a', 0), 'Speaker 1'), withName(line('them', 'b', 1), 'Speaker 2')]
    const after = [withName(before[0], 'Alice Johnson'), withName(before[1], 'Bob Smith')]
    expect(clusterNamePairsFromAlignment(before, after)).toEqual([
      { clusterLabel: 'Speaker 1', name: 'Alice Johnson' },
      { clusterLabel: 'Speaker 2', name: 'Bob Smith' }
    ])
  })

  it('returns empty for empty input, and never throws on mismatched-length arrays', () => {
    expect(clusterNamePairsFromAlignment([], [])).toEqual([])
    const before = [withName(line('them', 'a', 0), 'Speaker 1')]
    expect(clusterNamePairsFromAlignment(before, [])).toEqual([])
  })
})

describe('parseTeamsVtt', () => {
  it('parses a realistic multi-cue transcript with GUID cue identifiers', () => {
    const vtt = [
      'WEBVTT',
      '',
      '3214b3d0-0000-0000-0000-000000000001',
      '00:00:00.320 --> 00:00:03.510',
      '<v Alice Johnson>Hey everyone, thanks for joining today.</v>',
      '',
      '3214b3d0-0000-0000-0000-000000000002',
      '00:00:03.700 --> 00:00:07.900',
      '<v Bob Smith>No problem, glad to be here.</v>',
      '',
      '3214b3d0-0000-0000-0000-000000000003',
      '00:01:05.000 --> 00:01:09.250',
      "<v Alice Johnson>Let's talk about the Q3 roadmap.</v>",
      ''
    ].join('\n')

    const entries = parseTeamsVtt(vtt)
    expect(entries).toHaveLength(3)
    expect(entries[0]).toEqual({
      name: 'Alice Johnson',
      text: 'Hey everyone, thanks for joining today.',
      tSec: 0.32
    })
    expect(entries[1]).toEqual({ name: 'Bob Smith', text: 'No problem, glad to be here.', tSec: 3.7 })
    expect(entries[2].name).toBe('Alice Johnson')
    expect(entries[2].tSec).toBe(65) // 00:01:05.000
  })

  it('tolerates a cue with no voice tag and a cue with a missing closing tag', () => {
    const vtt = [
      'WEBVTT',
      '',
      '00:00:00.000 --> 00:00:02.000',
      'no speaker tag here',
      '',
      '00:00:02.000 --> 00:00:04.000',
      '<v Alice Johnson>unterminated voice span'
    ].join('\n')

    const entries = parseTeamsVtt(vtt)
    expect(entries).toHaveLength(2)
    expect(entries[0]).toEqual({ name: '', text: 'no speaker tag here', tSec: 0 })
    expect(entries[1]).toEqual({ name: 'Alice Johnson', text: 'unterminated voice span', tSec: 2 })
  })

  it('returns an empty array for empty/garbage/non-cue input', () => {
    expect(parseTeamsVtt('')).toEqual([])
    expect(parseTeamsVtt('WEBVTT\n')).toEqual([])
    expect(parseTeamsVtt('NOTE this file intentionally has no cues\n')).toEqual([])
  })
})

describe('SPK round 2 - a confirmed name is no longer a guess', () => {
  it('applySpeakerNames keeps the unsure mark on a one-clue suggestion', () => {
    const text = "Let's lock the Q3 roadmap today"
    const guess: TranscriptLine = { ...line('them', text, 10), name: 'Speaker 1', unsure: true }
    const { lines: out, named } = applySpeakerNames([guess], [entry('Alice Johnson', text, 10)])
    expect(named).toBe(1)
    expect(out[0].name).toBe('Alice Johnson')
    expect(out[0].nameState).toBe('suggestion')
    expect(out[0].unsure).toBe(true)
  })

  it('applySpeakerNames drops the unsure mark when an independent address confirms the name', () => {
    const text = "Let's lock the Q3 roadmap today"
    const guess: TranscriptLine = { ...line('them', text, 10), name: 'Speaker 1', unsure: true }
    const greeting = line('you', 'Hi Alice', 9)
    const { lines: out, named } = applySpeakerNames(
      [greeting, guess],
      [entry('Alice Johnson', text, 10)]
    )
    expect(named).toBe(1)
    expect(out[1].name).toBe('Alice Johnson')
    expect(out[1].nameState).toBe('confirmed')
    expect('unsure' in out[1]).toBe(false)
  })

  it('applySpeakerNames leaves an unmatched guess exactly as it was', () => {
    const text = 'Nothing in the invite matches this'
    const guess: TranscriptLine = { ...line('them', text, 10), name: 'Speaker 1', unsure: true }
    const { lines: out, named } = applySpeakerNames([guess], [])
    expect(named).toBe(0)
    expect(out[0]).toEqual(guess)
  })
})
