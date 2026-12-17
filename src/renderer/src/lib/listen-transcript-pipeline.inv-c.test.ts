import { afterEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import type { TranscriptLine } from '@shared/ipc'
import { createListenTranscriptPipeline, nextLineTimestamp } from './listen-transcript-pipeline'

function pipelineHost(live = true) {
  const lines: TranscriptLine[] = []
  const host: Record<string, unknown> = {}
  host.linesRef = { current: lines }
  host.setLines = (next: TranscriptLine[]) => {
    lines.splice(0, lines.length, ...next)
    ;(host.linesRef as { current: TranscriptLine[] }).current = lines
  }
  host.themRunRef = { current: '' }
  host.repeatRunRef = { current: { key: '', speaker: '', count: 0 } }
  host.provisionalRef = { current: null }
  host.onQRef = { current: undefined }
  host.cloudSttFinalizingRef = { current: false }
  host.cloudSegmentLinesRef = { current: new Map() }
  host.sessionStartedAtRef = { current: undefined }
  host.liveNow = () => live
  return { host, lines, pipeline: createListenTranscriptPipeline(() => host) }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('INV-27 transcript line identity', () => {
  it('INV-27 two finals in one millisecond keep distinct identities', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const { pipeline, lines } = pipelineHost(true)
    const first = pipeline.commitLine('north plan budget stays', 'you')
    const second = pipeline.commitLine('south plan budget stays', 'them')
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(first).not.toBe(second)
    pipeline.dropCommittedLine(first as number)
    expect(lines.map((line) => line.text)).toEqual(['south plan budget stays'])
  })
})

describe('INV-28 durable transcript', () => {
  it('INV-28 the saved document keeps line 0 after the live cap', () => {
    const { pipeline, lines } = pipelineHost(true)
    for (let i = 0; i < 151; i++) {
      expect(pipeline.commitLine(`Roadmap item ${i} stays in the notes`, 'you')).not.toBeNull()
    }
    expect(lines).toHaveLength(150)
    expect(lines[0]?.text).toContain('Roadmap item 1')
    expect(pipeline.text()).toContain('Roadmap item 0')
    expect(pipeline.linesForSave().map((line) => line.text)[0]).toContain('Roadmap item 0')
    expect(pipeline.linesForSave()).toHaveLength(151)
  })

  it('INV-28 checked to bound 200: every committed final is in the durable document', () => {
    for (let n = 0; n <= 200; n++) {
      const { pipeline, lines } = pipelineHost(true)
      for (let i = 0; i < n; i++) {
        expect(pipeline.commitLine(`Roadmap item ${i} stays in the notes`, i % 2 === 0 ? 'you' : 'them')).not.toBeNull()
      }
      const saved = pipeline.linesForSave()
      expect(saved).toHaveLength(n)
      expect(lines).toHaveLength(Math.min(n, 150))
      if (n > 150) expect(lines[0]?.text).toContain(`Roadmap item ${n - 150}`)
      for (let i = 0; i < n; i++) expect(saved[i]?.text).toContain(`Roadmap item ${i}`)
      if (n > 0) expect(pipeline.text()).toContain('Roadmap item 0')
    }
  }, 60_000)
})

const SEED = 20261128
const SPEECH = ['alpha plan budget', 'bravo plan budget', 'charlie plan budget'] as const

describe('INV-27 property', () => {
  it('INV-27 same-millisecond finals stay distinct under a frozen clock', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            speech: fc.constantFrom(...SPEECH),
            speaker: fc.constantFrom('you' as const, 'them' as const)
          }),
          { minLength: 1, maxLength: 8 }
        ),
        (steps) => {
          vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
          const { pipeline, lines } = pipelineHost(true)
          const committed: { t: number; text: string }[] = []
          steps.forEach((step, index) => {
            const text = `${step.speech} ${index}`
            const t = pipeline.commitLine(text, step.speaker)
            expect(t).not.toBeNull()
            committed.push({ t: t as number, text })
          })
          const ids = committed.map((line) => line.t)
          expect(new Set(ids).size).toBe(ids.length)
          expect(ids).toEqual([...ids].sort((a, b) => a - b))
          const drop = committed[0]
          pipeline.dropCommittedLine(drop.t)
          expect(lines.filter((line) => !line.provisional).map((line) => line.text)).toEqual(
            committed.slice(1).map((line) => line.text)
          )
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })
})

describe('nextLineTimestamp', () => {
  it('INV-27 a later clock wins and a repeated clock steps forward', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000_000 }),
        fc.integer({ min: 0, max: 1_000_000_000 }),
        (now, last) => {
          const t = nextLineTimestamp(now, last)
          expect(t).toBe(now > last ? now : last + 1)
          expect(t).toBeGreaterThan(last)
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
    expect(nextLineTimestamp(Number.NaN, 4)).toBe(5)
  })
})

describe('transcript bug classes', () => {
  it('third consecutive duplicate caption is dropped and a different line resets the run', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            speech: fc.constantFrom(...SPEECH),
            speaker: fc.constantFrom('you' as const, 'them' as const)
          }),
          { minLength: 1, maxLength: 12 }
        ),
        (steps) => {
          const { pipeline } = pipelineHost(true)
          let key = ''
          let speaker = ''
          let count = 0
          const kept: string[] = []
          for (const step of steps) {
            const same = key === step.speech && speaker === step.speaker
            count = same ? count + 1 : 1
            key = step.speech
            speaker = step.speaker
            const t = pipeline.commitLine(step.speech, step.speaker)
            if (count > 2) expect(t).toBeNull()
            else {
              expect(t).not.toBeNull()
              kept.push(step.speech)
            }
          }
          expect(pipeline.linesForSave().map((line) => line.text)).toEqual(kept)
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('a same-speaker caption keeps the provisional timestamp', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const { pipeline, lines } = pipelineHost(true)
    pipeline.beginProvisional('them')
    const t = pipeline.commitLine('alpha plan budget stays', 'them', undefined, true)
    expect(t).toBe(1_700_000_000_000)
    expect(lines[0]?.t).toBe(1_700_000_000_000)
    expect(lines[0]?.provisional).toBe(true)
  })

  it('provisional ellipsis is not in the saved document', () => {
    const { pipeline } = pipelineHost(true)
    pipeline.beginProvisional('you')
    expect(pipeline.linesForSave().some((line) => line.provisional || line.text === '…')).toBe(false)
    expect(pipeline.text()).toBe('')
    expect(pipeline.commitLine('alpha plan budget stays', 'you')).not.toBeNull()
    expect(pipeline.linesForSave().map((line) => line.text)).toEqual(['alpha plan budget stays'])
  })

  it('phantom and non-speech captions never commit', () => {
    const blocked = ['', '   ', 'you', 'thanks.', 'Thank you.', '[BELL RINGS]', '(applause)', '♪♪♪']
    for (const text of blocked) {
      const { pipeline, lines } = pipelineHost(true)
      expect(pipeline.commitLine(text, 'them')).toBeNull()
      expect(lines).toEqual([])
      expect(pipeline.linesForSave()).toEqual([])
    }
    const { pipeline, lines } = pipelineHost(true)
    expect(pipeline.commitLine('he said (loudly) hi there', 'you')).not.toBeNull()
    expect(lines.map((line) => line.text)).toEqual(['he said (loudly) hi there'])
  })

  it('LISTEN-AC-30 a rejected final clears that speaker partial and leaves the other speaker', () => {
    for (const rejected of ['[BELL RINGS]', 'alpha plan budget stays']) {
      const { pipeline, lines } = pipelineHost(true)
      pipeline.commitLine('bravo plan budget other', 'you', undefined, true)
      if (rejected !== '[BELL RINGS]') {
        expect(pipeline.commitLine(rejected, 'them')).not.toBeNull()
        expect(pipeline.commitLine(rejected, 'them')).not.toBeNull()
      }
      pipeline.beginProvisional('them')
      expect(lines.filter((line) => line.provisional)).toHaveLength(2)
      expect(pipeline.commitLine(rejected, 'them')).toBeNull()
      const left = lines.filter((line) => line.provisional)
      expect(left.map((line) => line.speaker)).toEqual(['you'])
    }
  })

  it('MQA-157 a dead session does not commit unless the cloud tail is finalizing', () => {
    const dead = pipelineHost(false)
    expect(dead.pipeline.commitLine('alpha plan budget stays', 'you')).toBeNull()
    expect(dead.pipeline.linesForSave()).toEqual([])
    ;(dead.host.cloudSttFinalizingRef as { current: boolean }).current = true
    expect(dead.pipeline.commitLine('alpha plan budget stays', 'you')).not.toBeNull()
    expect(dead.pipeline.linesForSave()).toHaveLength(1)
  })

  it('a cloud segment replace keeps one line and leaves a different segment', () => {
    const { pipeline, lines } = pipelineHost(true)
    const first = pipeline.commitLine('alpha plan budget first', 'them', undefined, false, { segmentId: 'seg-a' })
    const other = pipeline.commitLine('bravo plan budget other', 'you', undefined, false, { segmentId: 'seg-b' })
    const revised = pipeline.commitLine('alpha plan budget revised', 'them', undefined, false, { segmentId: 'seg-a' })
    expect(first).not.toBeNull()
    expect(other).not.toBeNull()
    expect(revised).not.toBeNull()
    const saved = pipeline.linesForSave()
    expect(saved).toHaveLength(2)
    expect(saved.map((line) => line.text)).toEqual(['bravo plan budget other', 'alpha plan budget revised'])
    expect(lines.filter((line) => line.text.includes('first'))).toEqual([])
  })

  it('clear drops the durable document and an unknown drop removes nothing', () => {
    const { pipeline, lines } = pipelineHost(true)
    const t = pipeline.commitLine('alpha plan budget stays', 'you')
    pipeline.dropCommittedLine((t as number) + 50)
    expect(lines).toHaveLength(1)
    pipeline.clear()
    expect(pipeline.linesForSave()).toEqual([])
    expect(pipeline.text()).toBe('')
    expect(lines).toEqual([])
  })
})

describe('echo final clears the live partial', () => {
  const you = 'Please send the revised plan tomorrow.'
  const partial = 'please send the revised'
  const echo = 'please send the revised plan tomorrow'

  it('drops the them partial and keeps the you line plus a you draft', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    try {
      const { pipeline, lines } = pipelineHost(true)
      expect(pipeline.commitLine(you, 'you')).not.toBeNull()
      vi.setSystemTime(1_700_000_001_000)
      const draft = pipeline.commitLine('today the client asked for a longer trial', 'you', undefined, true)
      expect(draft).not.toBeNull()
      vi.setSystemTime(1_700_000_002_000)
      expect(pipeline.commitLine(partial, 'them', undefined, true)).not.toBeNull()
      vi.setSystemTime(1_700_000_003_000)
      expect(pipeline.commitLine(echo, 'them')).toBeNull()
      expect(lines.map((line) => line.text)).toEqual([you, 'Today the client asked for a longer trial'])
      expect(lines.some((line) => line.speaker === 'them' && line.provisional)).toBe(false)
      expect(lines.some((line) => line.speaker === 'you' && line.provisional)).toBe(true)
      expect(pipeline.linesForSave().map((line) => line.text)).toEqual([you])
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a them readback once the you line is older than four seconds', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    try {
      const { pipeline, lines } = pipelineHost(true)
      expect(pipeline.commitLine(you, 'you')).not.toBeNull()
      vi.setSystemTime(1_700_000_001_000)
      expect(pipeline.commitLine(partial, 'them', undefined, true)).not.toBeNull()
      vi.setSystemTime(1_700_000_006_001)
      expect(pipeline.commitLine(echo, 'them')).not.toBeNull()
      expect(lines.map((line) => line.text)).toEqual([you, 'Please send the revised plan tomorrow.'])
      expect(lines[1]?.provisional).toBeUndefined()
      expect(lines[1]?.speaker).toBe('them')
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops a them echo that also repeats the previous them line', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    try {
      const { pipeline, lines } = pipelineHost(true)
      expect(pipeline.commitLine(you, 'them')).not.toBeNull()
      vi.setSystemTime(1_700_000_001_000)
      expect(pipeline.commitLine(you, 'you')).not.toBeNull()
      vi.setSystemTime(1_700_000_002_000)
      expect(pipeline.commitLine(partial, 'them', undefined, true)).not.toBeNull()
      vi.setSystemTime(1_700_000_003_000)
      expect(pipeline.commitLine(echo, 'them')).toBeNull()
      expect(lines.map((line) => line.text)).toEqual([you, you])
      expect(lines.some((line) => line.provisional)).toBe(false)
      expect(pipeline.linesForSave().map((line) => line.text)).toEqual([you, you])
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops a them partial when the stitched final is the you line', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    const them = 'We should ship the fix today.'
    const partial = 'ship the fix today please send the revised'
    const finalText = 'ship the fix today please send the revised plan tomorrow'
    try {
      const { pipeline, lines } = pipelineHost(true)
      expect(pipeline.commitLine(them, 'them')).not.toBeNull()
      vi.setSystemTime(1_700_000_001_000)
      expect(pipeline.commitLine(you, 'you')).not.toBeNull()
      vi.setSystemTime(1_700_000_002_000)
      expect(pipeline.commitLine(partial, 'them', undefined, true)).not.toBeNull()
      expect(lines.map((line) => line.text)).toEqual([them, you, 'please send the revised'])
      vi.setSystemTime(1_700_000_003_000)
      expect(pipeline.commitLine(finalText, 'them')).toBeNull()
      expect(lines.map((line) => line.text)).toEqual([them, you])
      expect(lines.some((line) => line.provisional)).toBe(false)
      expect(pipeline.linesForSave().map((line) => line.text)).toEqual([them, you])
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a stitched readback once the you line is older than four seconds', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    const them = 'We should ship the fix today.'
    const partial = 'ship the fix today please send the revised'
    const finalText = 'ship the fix today please send the revised plan tomorrow'
    try {
      const { pipeline, lines } = pipelineHost(true)
      expect(pipeline.commitLine(them, 'them')).not.toBeNull()
      expect(pipeline.commitLine(you, 'you')).not.toBeNull()
      vi.setSystemTime(1_700_000_006_001)
      expect(pipeline.commitLine(partial, 'them', undefined, true)).not.toBeNull()
      expect(pipeline.commitLine(finalText, 'them')).not.toBeNull()
      expect(lines.map((line) => line.text)).toEqual([them, you, 'please send the revised plan tomorrow.'])
      expect(lines[2]?.speaker).toBe('them')
      expect(lines[2]?.provisional).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a blank final does not remove the partial caption', () => {
    const { pipeline, lines } = pipelineHost(true)
    expect(pipeline.commitLine(partial, 'them', undefined, true)).not.toBeNull()
    expect(pipeline.commitLine('   ', 'them')).toBeNull()
    expect(pipeline.commitLine('', 'them')).toBeNull()
    expect(lines.map((line) => line.text)).toEqual([partial])
  })

  it('a one-word overlap final does not remove an unrelated partial', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    try {
      const { pipeline, lines } = pipelineHost(true)
      expect(pipeline.commitLine('Please confirm the budget is three.', 'them')).not.toBeNull()
      vi.setSystemTime(1_700_000_001_000)
      expect(pipeline.commitLine('the client asked for a longer trial', 'them', undefined, true)).not.toBeNull()
      vi.setSystemTime(1_700_000_002_000)
      expect(pipeline.commitLine('three', 'them')).toBeNull()
      expect(lines.map((line) => line.text)).toEqual([
        'Please confirm the budget is three.',
        'The client asked for a longer trial'
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a stopped session leaves the partial when a late echo arrives', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    try {
      const { host, pipeline, lines } = pipelineHost(true)
      expect(pipeline.commitLine(you, 'you')).not.toBeNull()
      vi.setSystemTime(1_700_000_001_000)
      expect(pipeline.commitLine(partial, 'them', undefined, true)).not.toBeNull()
      host.liveNow = () => false
      vi.setSystemTime(1_700_000_002_000)
      expect(pipeline.commitLine(echo, 'them')).toBeNull()
      expect(lines.map((line) => line.text)).toEqual([you, partial])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('attachSpeakerName user correction guard', () => {
  it('upgrades automatic Unknown speaker labels while preserving corrected-by-user labels', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    try {
      const { host, pipeline, lines } = pipelineHost(true)
      const tAuto = pipeline.commitLine('First remote turn.', 'them', 'Unknown speaker')
      vi.setSystemTime(1_700_000_001_000)
      const tUserUnknown = pipeline.commitLine('Second remote turn.', 'them', 'Speaker 1')
      vi.setSystemTime(1_700_000_002_000)
      const tUserCluster = pipeline.commitLine('Third remote turn.', 'them', 'Speaker 2')
      expect(tAuto).not.toBeNull()
      expect(tUserUnknown).not.toBeNull()
      expect(tUserCluster).not.toBeNull()

      const corrected = lines.map((l) => {
        if (l.t === tUserUnknown) return { ...l, name: 'Unknown speaker', nameState: 'corrected-by-user' as const }
        if (l.t === tUserCluster) return { ...l, name: 'Speaker 2', nameState: 'corrected-by-user' as const }
        return l
      })
      ;(host.setLines as (next: TranscriptLine[]) => void)(corrected)

      pipeline.attachSpeakerName(tAuto as number, 'Alice')
      pipeline.attachSpeakerName(tUserUnknown as number, 'Bob')
      pipeline.attachSpeakerName(tUserCluster as number, 'Carol')

      expect(lines.find((l) => l.t === tAuto)?.name).toBe('Alice')
      expect(lines.find((l) => l.t === tUserUnknown)?.name).toBe('Unknown speaker')
      expect(lines.find((l) => l.t === tUserCluster)?.name).toBe('Speaker 2')
    } finally {
      vi.useRealTimers()
    }
  })
})
