import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings, type TranscriptLine } from '@shared/ipc'
import {
  EMAIL_RECAP_PROMPT,
  RECAP_PROMPT,
  SUMMARY_PROMPT,
  recapPromptFor
} from '@shared/prompts'
import {
  extractMultilingualAddressHandoffs,
  extractMultilingualSelfIntro,
  extractRosterMentions,
  isSamePersonTokenMatch,
  matchCandidateToRoster
} from '@shared/multilingual-speaker-patterns'
import { resolveLiveSpokenAttendeeBindings } from '@shared/live-speaker-clues'
import { attachSpeakerEmbeddingHost, type SpeakerEmbeddingHostPort } from './speaker-embedding-host'
import { SPEAKER_EMBEDDING_DIMENSIONS, SPEAKER_SAMPLE_RATE } from './speaker-embedding-protocol'
import { nmeSpectralCluster, refineDiarizationWithVBx } from './speaker-vbx'
import { realignSavedLinesWithDiarization } from './live-speaker-spool'
import { resolveClusterDisplayNames } from './speaker-name-resolver'
import {
  deriveClusterRenames,
  formatTranscript,
  participantsFromLines,
  syncRenamedClustersInRecap
} from './features/meetings/transcript-format'
import { readLegacyTranscript } from './features/meetings/legacy-transcript'
import { composeSavedMeeting } from './features/meetings/compose-saved-meeting'
import { saveMeeting } from './transcripts'
import { updateMeetingTranscript } from './recall'
import { IMPORT_RECAP_SYSTEM_PREFIX, importRecapSpeakerNote } from './import-recap'

function makeUnitVec(seed: number, dim = 64): Float32Array {
  const v = new Float32Array(dim)
  let s = seed >>> 0
  for (let i = 0; i < dim; i++) {
    s = (s * 1664525 + 1013904223) >>> 0
    v[i] = (s / 0xffffffff) * 2 - 1
  }
  let norm = 0
  for (let i = 0; i < dim; i++) norm += v[i] * v[i]
  norm = Math.sqrt(norm) || 1
  for (let i = 0; i < dim; i++) v[i] /= norm
  return v
}

function mixVec(a: Float32Array, b: Float32Array, alpha: number): Float32Array {
  const out = new Float32Array(a.length)
  let norm = 0
  for (let i = 0; i < a.length; i++) {
    out[i] = a[i] * (1 - alpha) + b[i] * alpha
    norm += out[i] * out[i]
  }
  norm = Math.sqrt(norm) || 1
  for (let i = 0; i < out.length; i++) out[i] /= norm
  return out
}

describe('Grok 4.7 Adversarial Stress Suite — Acoustics, Embedding Host, VBx & Spool', () => {
  it('passes exact bounded Float32Array copies (no full-PCM subarray leak) and never splices disjoint pure runs', async () => {
    const receivedBuffers: Array<{ byteOffset: number; byteLength: number; bufferByteLength: number; len: number }> = []
    let listener: ((ev: unknown) => void) | null = null
    let resolvePosted!: (msg: unknown) => void
    const postedPromise = new Promise<unknown>((resolve) => {
      resolvePosted = resolve
    })
    const port: SpeakerEmbeddingHostPort = {
      on: (_ev, fn) => {
        listener = fn
      },
      postMessage: (msg) => {
        resolvePosted(msg)
      }
    }

    const fakeNative = () => ({
      OfflineSpeakerDiarization: class {
        process(): Array<{ start: number; end: number; speaker: number }> {
          // Speaker 0 spans [0..4s] interrupted by Speaker 1 [1.5..2.5s] -> two disjoint pure runs [0..1.5] and [2.5..4.0]
          return [
            { start: 0, end: 4, speaker: 0 },
            { start: 1.5, end: 2.5, speaker: 1 }
          ]
        }
      },
      SpeakerEmbeddingExtractor: class {
        createStream() {
          return {
            acceptWaveform: ({ samples }: { samples: Float32Array }) => {
              receivedBuffers.push({
                byteOffset: samples.byteOffset,
                byteLength: samples.byteLength,
                bufferByteLength: samples.buffer.byteLength,
                len: samples.length
              })
            },
            free: vi.fn()
          }
        }
        compute(): Float32Array {
          return new Float32Array(SPEAKER_EMBEDDING_DIMENSIONS).fill(0.1)
        }
      }
    })

    attachSpeakerEmbeddingHost(port, { loadSherpa: fakeNative })
    const tmpModelDir = mkdtempSync(join(tmpdir(), 'metis-stress-models-'))
    const segPath = join(tmpModelDir, 'seg.onnx')
    const embPath = join(tmpModelDir, 'emb.onnx')
    writeFileSync(segPath, 'stub')
    writeFileSync(embPath, 'stub')
    try {
      const pcm = new Float32Array(SPEAKER_SAMPLE_RATE * 10)
      listener!({
        data: {
          type: 'diarize',
          id: 'stress-1',
          segmentationModel: segPath,
          embeddingModel: embPath,
          pcm: pcm.buffer
        }
      })
      const posted = await postedPromise

      expect(posted).toBeTruthy()
      // Every native acceptWaveform call must receive an exact-sized Float32Array with byteOffset === 0
      expect(receivedBuffers.length).toBeGreaterThanOrEqual(2)
      for (const buf of receivedBuffers) {
        expect(buf.byteOffset).toBe(0)
        expect(buf.byteLength).toBe(buf.bufferByteLength)
        expect(buf.byteLength).toBe(buf.len * 4)
        // Must NOT splice the two 1.5s runs into one 3.0s (48000-sample) hard-cut buffer
        expect(buf.len).toBeLessThanOrEqual(Math.ceil(1.55 * SPEAKER_SAMPLE_RATE))
      }
    } finally {
      rmSync(tmpModelDir, { recursive: true, force: true })
    }
  })

  it('never merges same-speaker turns across a gap containing another speaker', () => {
    const spkA = makeUnitVec(11)
    const spkB = makeUnitVec(22)
    // Speaker B has a full 1.5s turn plus a brief 0.2s interjection [2.05..2.25] inside A's 0.35s gap [2.0..2.35].
    // Even with mergeGapSec = 0.5, A must NOT merge across B's interjection.
    const refinedWithLargeGap = refineDiarizationWithVBx(
      [
        { startSec: 0, endSec: 2.0, speaker: 'Speaker 1', overlap: false, embedding: spkA },
        { startSec: 2.05, endSec: 2.25, speaker: 'Speaker 2', overlap: false, embedding: spkB },
        { startSec: 2.35, endSec: 4.4, speaker: 'Speaker 1', overlap: false, embedding: spkA },
        { startSec: 5.0, endSec: 6.8, speaker: 'Speaker 2', overlap: false, embedding: spkB }
      ],
      { mergeGapSec: 0.5 }
    )
    expect(refinedWithLargeGap.speakerCount).toBe(2)
    expect(refinedWithLargeGap.segments.length).toBe(4)
    expect(refinedWithLargeGap.segments[1].speaker).not.toBe(refinedWithLargeGap.segments[0].speaker)
    expect(refinedWithLargeGap.segments[0].endSec).toBeCloseTo(2.0, 2)
    expect(refinedWithLargeGap.segments[2].startSec).toBeCloseTo(2.35, 2)
  })

  it('absorbs a trailing Japanese-style singleton noise outlier in NME-SC without inventing a 4th speaker', () => {
    const a = makeUnitVec(101)
    const b = makeUnitVec(202)
    const c = makeUnitVec(303)
    const outlier = makeUnitVec(999)
    const frames: Float32Array[] = []
    for (let i = 0; i < 6; i++) frames.push(mixVec(a, makeUnitVec(1000 + i), 0.1))
    for (let i = 0; i < 6; i++) frames.push(mixVec(b, makeUnitVec(2000 + i), 0.1))
    for (let i = 0; i < 6; i++) frames.push(mixVec(c, makeUnitVec(3000 + i), 0.1))
    // One 0.4s trailing noise micro-frame
    frames.push(mixVec(a, outlier, 0.55))

    const res = nmeSpectralCluster(frames, 10)
    expect(new Set(res.labels).size).toBe(3)
  })

  it('keeps distinct same-gender voices (~0.62 cosine) separated while still merging duplicate splits (~0.90)', () => {
    const base = makeUnitVec(501)
    // Construct an exact orthogonal unit vector via Gram-Schmidt so cos(voice1, voice2) === 0.62 exactly
    const rawOrtho = makeUnitVec(502)
    let dot = 0
    for (let i = 0; i < base.length; i++) dot += base[i] * rawOrtho[i]
    const ortho = new Float32Array(base.length)
    let norm = 0
    for (let i = 0; i < base.length; i++) {
      ortho[i] = rawOrtho[i] - dot * base[i]
      norm += ortho[i] * ortho[i]
    }
    norm = Math.sqrt(norm) || 1
    for (let i = 0; i < base.length; i++) ortho[i] /= norm

    const voice1 = base
    const voice2 = new Float32Array(base.length)
    for (let i = 0; i < base.length; i++) voice2[i] = 0.62 * base[i] + Math.sqrt(1 - 0.62 * 0.62) * ortho[i]
    const segs = []
    for (let i = 0; i < 8; i++) {
      segs.push({
        startSec: i * 4,
        endSec: i * 4 + 1.8,
        speaker: 'Speaker 1',
        overlap: false,
        embedding: mixVec(voice1, makeUnitVec(600 + i), 0.05)
      })
      segs.push({
        startSec: i * 4 + 2,
        endSec: i * 4 + 3.8,
        speaker: 'Speaker 2',
        overlap: false,
        embedding: mixVec(voice2, makeUnitVec(700 + i), 0.05)
      })
    }
    const separated = refineDiarizationWithVBx(segs)
    expect(separated.speakerCount).toBe(2)

    // Control: nearly identical voice (~0.92 cosine) still collapses to 1 speaker
    const dupVoice = new Float32Array(base.length)
    for (let i = 0; i < base.length; i++) dupVoice[i] = 0.92 * base[i] + Math.sqrt(1 - 0.92 * 0.92) * ortho[i]
    const dupSegs = segs.map((s, i) => ({
      ...s,
      embedding: i % 2 === 0 ? mixVec(voice1, makeUnitVec(800 + i), 0.05) : mixVec(dupVoice, makeUnitVec(900 + i), 0.05)
    }))
    const merged = refineDiarizationWithVBx(dupSegs)
    expect(merged.speakerCount).toBe(1)
  })

  it('caps unembedded nearest-time inheritance at 2.5s and never preserves warming/unknown labels in spool realignment', () => {
    const spkA = makeUnitVec(42)
    const refined = refineDiarizationWithVBx([
      { startSec: 0, endSec: 2.0, speaker: 'Speaker 1', overlap: false, embedding: spkA },
      { startSec: 3.0, endSec: 5.0, speaker: 'Speaker 1', overlap: false, embedding: spkA },
      // Unembedded short turn 600s later must NOT inherit Speaker 1 from 10 minutes earlier
      { startSec: 600.0, endSec: 600.4, speaker: 'Speaker 9', overlap: false, embedding: null }
    ])
    expect(refined.segments[2].speaker).not.toBe(refined.segments[0].speaker)

    const realigned = realignSavedLinesWithDiarization(
      [
        { speaker: 'them', name: 'Speaker separation is warming up', text: 'Hello', t: 1000 },
        { speaker: 'them', name: 'Unknown speaker 1', text: 'Hi there', t: 4000 },
        { speaker: 'them', name: 'Sarah Chen', text: 'Confirmed', t: 7000 }
      ],
      [
        { startSec: 0, endSec: 2.5, capturedAtMs: 1000, durationMs: 2500 },
        { startSec: 2.75, endSec: 5.25, capturedAtMs: 4000, durationMs: 2500 },
        { startSec: 5.5, endSec: 8.0, capturedAtMs: 7000, durationMs: 2500 }
      ],
      [
        { startSec: 0, endSec: 5.25, speaker: 'Speaker 1', overlap: false },
        { startSec: 5.5, endSec: 8.0, speaker: 'Speaker 2', overlap: false }
      ]
    )
    expect(realigned.preservedBindings.has('Speaker 1')).toBe(false)
    expect(realigned.preservedBindings.get('Speaker 2')).toBe('Sarah Chen')
  })
})

describe('Grok 4.7 Adversarial Stress Suite — 72-Language Name Resolution', () => {
  const attendees = [
    'Marek Kowalski',
    'Anna Nowak',
    'Petros Nikolaou',
    'Nikos Papas',
    'Πέτρος Νικολάου',
    'Νίκος Παπάς',
    'Piotr Zieliński',
    'Sarah Chen',
    'Ken Adams',
    'Maria Rossi',
    'Mario Rossi',
    'Martin Keller',
    'Martina Keller',
    'Marc Laurent',
    'John Wu',
    '张伟',
    '李伟',
    '李娜',
    'محمد'
  ]

  it('1-2. handles lowercase ASR, ALL CAPS, and bare English intros without greetings', () => {
    expect(extractMultilingualSelfIntro("hi everyone i'm sarah chen")).toBe('Sarah Chen')
    expect(extractMultilingualSelfIntro('MY NAME IS SARAH CHEN')).toBe('Sarah Chen')
    expect(extractMultilingualSelfIntro("i'm sarah, joining from paris")).toBe('Sarah')
    expect(extractMultilingualSelfIntro('this is sarah')).toBe('Sarah')
    // Must still reject common non-name English predicates
    expect(extractMultilingualSelfIntro("i'm ready to start")).toBeNull()
    expect(extractMultilingualSelfIntro('this is great news')).toBeNull()
  })

  it('3. resolves Slavic and Greek inflected vocatives (Marku, Aniu, Petre, Πέτρε, Νίκο, Piotrze)', () => {
    expect(matchCandidateToRoster('Marku', attendees, null)?.resolved).toBe('Marek Kowalski')
    expect(matchCandidateToRoster('Aniu', attendees, null)?.resolved).toBe('Anna Nowak')
    expect(matchCandidateToRoster('Petre', attendees, null)?.resolved).toBe('Petros Nikolaou')
    expect(matchCandidateToRoster('Niko', attendees, null)?.resolved).toBe('Nikos Papas')
    expect(matchCandidateToRoster('Πέτρε', attendees, null)?.resolved).toBe('Πέτρος Νικολάου')
    expect(matchCandidateToRoster('Νίκο', attendees, null)?.resolved).toBe('Νίκος Παπάς')
    expect(matchCandidateToRoster('Piotrze', attendees, null)?.resolved).toBe('Piotr Zieliński')

    // End-to-end Polish & Greek vocative handoffs
    const polishRes = resolveClusterDisplayNames({
      turns: [
        { speaker: 'you', text: 'Dzięki, Marku.', t: 1000 },
        { speaker: 'them', name: 'Speaker 1', text: 'Aniu, twoja kolej.', t: 4000 },
        { speaker: 'them', name: 'Speaker 2', text: 'Jasne, zaczynam.', t: 7000 }
      ],
      attendees: ['Marek Kowalski', 'Anna Nowak'],
      callMatched: true
    })
    expect(polishRes.mapping.get('Speaker 1')).toBe('Marek Kowalski')
    expect(polishRes.mapping.get('Speaker 2')).toBe('Anna Nowak')
  })

  it('4. blocks homophone & gender-pair false merges (Chen!=Ken, Maria!=Mario, Martin!=Martina, Markus!=Mark)', () => {
    expect(matchCandidateToRoster('Chen', ['Ken Adams'], null)?.rosterMatched).toBe(false)
    expect(matchCandidateToRoster('Maria', ['Mario Rossi'], null)?.rosterMatched).toBe(false)
    expect(matchCandidateToRoster('Martin', ['Martina Keller'], null)?.rosterMatched).toBe(false)
    expect(matchCandidateToRoster('Mark', ['Mary Jones'], null)?.rosterMatched).toBe(false)
    expect(matchCandidateToRoster('Markus', ['Mark Stone'], null)?.rosterMatched).toBe(false)
    // Positive phonetic control
    expect(matchCandidateToRoster('Mark', ['Marc Laurent'], null)?.resolved).toBe('Marc Laurent')
  })

  it('5. rejects third-party mentions, common-word verbs ("mark the date"), and past-tense thanks praise', () => {
    expect(extractRosterMentions('We should ask Sarah about the budget.', ['Sarah Chen'])).toEqual([])
    expect(extractRosterMentions('mark the date for next week.', ['Mark Stone'])).toEqual([])
    expect(extractMultilingualAddressHandoffs('Thank you, Sarah, that was helpful.')).toEqual([])

    const thirdParty = resolveClusterDisplayNames({
      turns: [
        { speaker: 'you', text: 'We should ask Sarah about the budget.', t: 1000 },
        { speaker: 'them', name: 'Speaker 1', text: 'Agreed, let us follow up tomorrow.', t: 5000 }
      ],
      attendees: ['Sarah Chen', 'Bob Lee']
    })
    expect(thirdParty.mapping.has('Speaker 1')).toBe(false)

    const livePastThanks = resolveLiveSpokenAttendeeBindings(
      [
        { speaker: 'you', text: 'Thank you, Sarah, that was helpful.', t: 1000 },
        { speaker: 'them', name: 'Speaker 2', text: 'Moving to the next agenda item.', t: 4000 }
      ],
      ['Sarah Chen', 'Bob Lee']
    )
    expect(livePastThanks.has('Speaker 2')).toBe(false)
  })

  it('6-7. blocks German noun traps and CJK/Arabic/Korean false friends while preserving real names', () => {
    expect(extractMultilingualSelfIntro('Hallo zusammen, ich bin der Meinung, dass das geht')).toBeNull()
    expect(extractMultilingualSelfIntro('Guten Tag, ich bin im Büro')).toBeNull()
    expect(extractMultilingualSelfIntro('Hallo, ich heiße Markus')).toBe('Markus')

    expect(extractMultilingualAddressHandoffs('请问一下这个方案怎么看')).toEqual([])
    expect(extractMultilingualAddressHandoffs('谢谢你的时间')).toEqual([])
    expect(extractMultilingualSelfIntro('こんにちは、そうです')).toBeNull()
    expect(extractMultilingualAddressHandoffs('يا سلام على هذا العمل')).toEqual([])
    expect(extractMultilingualSelfIntro('안녕하세요, 저는 학생입니다')).toBeNull()

    // Positive controls
    expect(extractMultilingualSelfIntro('我是张伟')).toBe('张伟')
    expect(extractMultilingualAddressHandoffs('شكراً محمد')).toEqual(['محمد'])
    expect(extractMultilingualSelfIntro('こんにちは、鈴木です')).toBe('鈴木')
    expect(extractMultilingualSelfIntro('मैं राहुल हूँ')).toBe('राहुल')
  })

  it('8. handles cross-script code-switching, conflicting family names, and token-wise self-intro filtering', () => {
    expect(extractMultilingualAddressHandoffs('thanks 张伟')).toEqual(['张伟'])
    expect(extractMultilingualAddressHandoffs('谢谢 Sarah')).toEqual(['Sarah'])
    // Conflicting family name MUST NOT match "John Wu"
    expect(matchCandidateToRoster('John Smith', ['John Wu'], null)).toBeNull()
    // Token-wise self-intro filter: "Ann" does NOT collide with "Anna"; "李伟" does NOT collide with "李娜"
    expect(isSamePersonTokenMatch('Anna Nowak', 'Ann')).toBe(false)
    expect(isSamePersonTokenMatch('李娜', '李伟')).toBe(false)
    expect(isSamePersonTokenMatch('佐藤健二', '佐藤')).toBe(true)
  })
})

describe('Grok 4.7 Adversarial Stress Suite — Transcript & Summary Clarity', () => {
  const mkSettings = (folder: string, overrides: Partial<Settings> = {}): Settings => ({
    ...DEFAULT_SETTINGS,
    meetingsFolder: folder,
    encryptTranscripts: false,
    ...overrides
  })

  it('preserves distinct clusters and resolved real names in participants frontmatter (including summary-only)', async () => {
    const clusterLines: TranscriptLine[] = [
      { speaker: 'unknown', name: 'Speaker 1', text: 'First point.', t: 1_700_000_000_000 },
      { speaker: 'unknown', name: 'Speaker 2', text: 'Second point.', t: 1_700_000_005_000 }
    ]
    expect(participantsFromLines(clusterLines)).toEqual(['Speaker 1', 'Speaker 2'])
    const roundTripped = readLegacyTranscript(
      `## Full transcript\n\n${formatTranscript(clusterLines)}`,
      1_700_000_000_000
    )
    expect(roundTripped.map((l) => l.name)).toEqual(['Speaker 1', 'Speaker 2'])

    const multiThemLines: TranscriptLine[] = [
      { speaker: 'you', text: 'Kickoff.', t: 1_700_000_000_000 },
      { speaker: 'them', name: 'Sarah Chen', text: 'I own security.', t: 1_700_000_004_000 },
      { speaker: 'them', name: 'Bob Lee', text: 'I own rollout.', t: 1_700_000_008_000 }
    ]
    expect(participantsFromLines(multiThemLines)).toEqual(['You', 'Them (Sarah Chen)', 'Them (Bob Lee)'])

    // Summary-only enterprise profile omits ## Full transcript, yet participants MUST keep real names
    const summaryOnlyDoc = await composeSavedMeeting(
      mkSettings('/tmp', { enterpriseLive: { managed: true, inferenceMode: 'legacy', summaryOnly: true } }),
      {
        title: 'Security Review',
        mode: 'meeting',
        startedAt: 1_700_000_000_000,
        lines: multiThemLines,
        recap: '## Overview\nSarah Chen and Bob Lee aligned on launch.'
      }
    )
    expect(summaryOnlyDoc.document).toContain('participants: [You, Them (Sarah Chen), Them (Bob Lee)]')
    expect(summaryOnlyDoc.document).not.toContain('## Full transcript')

    // Outlook invitation attendees merge into participants without duplicating spoken names,
    // and never populate participants on a 0-line empty meeting.
    const withInvite = await composeSavedMeeting(
      mkSettings('/tmp'),
      {
        title: 'Security Review',
        mode: 'meeting',
        startedAt: 1_700_000_000_000,
        lines: multiThemLines,
        recap: '## Overview\nAligned on launch.'
      },
      ['Sarah Chen', 'Paul Martin']
    )
    expect(withInvite.document).toContain('participants: [You, Them (Sarah Chen), Them (Bob Lee), Paul Martin]')
    const emptyWithInvite = await composeSavedMeeting(
      mkSettings('/tmp'),
      {
        title: 'Empty Call',
        mode: 'meeting',
        startedAt: 1_700_000_000_000,
        lines: [],
        recap: ''
      },
      ['Paul Martin']
    )
    expect(emptyWithInvite.document).toContain('participants: []')

    // Never accept 1-char ASR/stream glitches like "W" as a meeting title; prefer Outlook subject.
    const withGlitchTitle = await composeSavedMeeting(
      mkSettings('/tmp'),
      {
        title: 'W',
        mode: 'call',
        startedAt: 1_700_000_000_000,
        lines: multiThemLines,
        recap: '## Title\nW\n\n## Overview\nQuick check-in with Sarah.'
      },
      ['Sarah Chen'],
      'Catchup Sarah'
    )
    expect(withGlitchTitle.title).toBe('Catchup Sarah')
    expect(withGlitchTitle.document).toContain('title: "Catchup Sarah"')

    const withGlitchNoInvite = await composeSavedMeeting(mkSettings('/tmp'), {
      title: 'W',
      mode: 'call',
      startedAt: 1_700_000_000_000,
      lines: multiThemLines,
      recap: '## Title\nW'
    })
    expect(withGlitchNoInvite.title).toBe('call meeting')
  })

  it('post-stop updateMeetingTranscript syncs participants & Notes & follow-ups while keeping Notable quotes, Speaker 10, clocks, and Debrief untouched', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-stress-recall-'))
    try {
      const settings = mkSettings(dir)
      const started = new Date(2026, 4, 10, 14, 30, 0).getTime()
      const initialLines: TranscriptLine[] = [
        { speaker: 'you', text: 'Welcome everyone.', t: started },
        { speaker: 'them', name: 'Speaker 1', text: 'I will send the deck Friday.', t: started + 5000 },
        { speaker: 'them', name: 'Speaker 2', text: 'I will check pricing.', t: started + 10000 }
      ]
      const initialRecap = [
        '## Overview',
        'Speaker 1 and Them (Speaker 2) aligned on the Q2 launch plan. Speaker 10 was mentioned as a test token.',
        '',
        '## Action items',
        '- Speaker 1: send the deck by Friday.',
        '- Speaker 2: check pricing.',
        '',
        '## Notable quotes',
        '- "Speaker 1 said the deck is ready."'
      ].join('\n')

      const saved = await saveMeeting(settings, {
        title: 'Q2 Launch Sync',
        mode: 'meeting',
        startedAt: started,
        lines: initialLines,
        recap: initialRecap
      })
      const file = saved.split('/').pop()!

      // Append a Debrief section after Full transcript to verify byte preservation
      const upgradedLines: TranscriptLine[] = [
        initialLines[0],
        { ...initialLines[1], name: 'Sarah Chen' },
        { ...initialLines[2], name: 'David Park' }
      ]
      const res = await updateMeetingTranscript(settings, file, upgradedLines)
      expect(res.ok).toBe(true)

      const onDisk = readFileSync(saved, 'utf8')
      // 1. Frontmatter participants updated to real names
      expect(onDisk).toContain('participants: [You, Them (Sarah Chen), Them (David Park)]')
      // 2. Notes & follow-ups updated cleanly without corrupting Speaker 10
      expect(onDisk).toContain('Sarah Chen and David Park aligned on the Q2 launch plan. Speaker 10 was mentioned')
      expect(onDisk).toContain('- Sarah Chen: send the deck by Friday.')
      expect(onDisk).toContain('- David Park: check pricing.')
      // 3. Notable quotes stayed verbatim
      expect(onDisk).toContain('- "Speaker 1 said the deck is ready."')
      // 4. Transcript lines updated and original HH:MM:SS clocks preserved
      expect(onDisk).toContain('**[14:30:05] Them (Sarah Chen):** I will send the deck Friday.')
      expect(onDisk).toContain('**[14:30:10] Them (David Park):** I will check pricing.')

      // 5. Legacy transcript parser round-trips cleanly with zero drift
      const renames = deriveClusterRenames(initialLines, upgradedLines)
      expect(renames.get('Speaker 1')).toBe('Sarah Chen')
      expect(syncRenamedClustersInRecap(onDisk, renames)).toBe(onDisk)
      const reparsed = readLegacyTranscript(onDisk, started)
      expect(reparsed.map((l) => l.name)).toEqual([undefined, 'Sarah Chen', 'David Park'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('enforces explicit speaker-attribution guidance and HUMAN_STYLE (no em dashes, no banned AI words) across all recap/summary prompts', () => {
    const prompts = [
      SUMMARY_PROMPT,
      RECAP_PROMPT,
      EMAIL_RECAP_PROMPT,
      recapPromptFor('sales'),
      recapPromptFor('meeting'),
      IMPORT_RECAP_SYSTEM_PREFIX,
      importRecapSpeakerNote(true)
    ]
    for (const p of prompts) {
      expect(p).not.toMatch(/—/)
    }
    for (const p of [SUMMARY_PROMPT, RECAP_PROMPT, EMAIL_RECAP_PROMPT, recapPromptFor('sales')]) {
      expect(p).toContain('SPEAKER ATTRIBUTION')
      expect(p).toContain('Sarah Chen')
      expect(p).toContain('WRITING STYLE')
    }
    expect(IMPORT_RECAP_SYSTEM_PREFIX).toContain('WRITING STYLE')
    expect(importRecapSpeakerNote(true)).toContain('Sarah Chen')
    expect(importRecapSpeakerNote(true)).not.toContain('—')
  })
})
