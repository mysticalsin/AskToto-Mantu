import { describe, expect, it } from 'vitest'
import { finalLatencyMs, firstPartialMs, percentile, queueWaits, renderReport, summarize } from './report.mjs'

describe('speech hop percentiles', () => {
  it('uses an inclusive nearest-rank percentile and keeps a measured zero', () => {
    expect(percentile([10, 20, 30, 40], 50)).toBe(20)
    expect(percentile([10, 20, 30, 40], 95)).toBe(40)
    expect(percentile([1, 2, 3, 4, 5], 50)).toBe(3)
    expect(percentile([1, 2, 3, 4, 5], 95)).toBe(5)
    expect(percentile([4], 50)).toBe(4)
    expect(percentile([4], 95)).toBe(4)
    expect(percentile([4], 0)).toBe(4)
    expect(percentile([4], 100)).toBe(4)
    expect(percentile([0, 0, 5], 50)).toBe(0)
    expect(percentile([3, 1, 2], 50)).toBe(2)
  })

  it('returns null for an empty or unusable series and never invents a number', () => {
    expect(percentile([], 95)).toBeNull()
    expect(percentile(null, 95)).toBeNull()
    expect(percentile(undefined, 50)).toBeNull()
    expect(percentile([10], Number.NaN)).toBeNull()
    expect(percentile([10], -1)).toBeNull()
    expect(percentile([10], 101)).toBeNull()
    expect(percentile([Number.NaN, Number.POSITIVE_INFINITY], 50)).toBeNull()
    expect(percentile([1, Number.NaN, 3], 50)).toBe(1)
  })

  it('summarizes p50, p95 and max, and labels an empty series UNKNOWN', () => {
    expect(summarize([10, 20, 30, 40])).toEqual({ n: 4, p50: 20, p95: 40, max: 40 })
    expect(summarize([1.5, 2.5])).toEqual({ n: 2, p50: 1.5, p95: 2.5, max: 2.5 })
    expect(summarize([])).toEqual({ n: 0, p50: 'UNKNOWN', p95: 'UNKNOWN', max: 'UNKNOWN' })
    expect(summarize(null)).toEqual({ n: 0, p50: 'UNKNOWN', p95: 'UNKNOWN', max: 'UNKNOWN' })
    expect(summarize([Number.NaN])).toEqual({ n: 0, p50: 'UNKNOWN', p95: 'UNKNOWN', max: 'UNKNOWN' })
    expect(summarize([8, Number.NaN, 2])).toEqual({ n: 2, p50: 2, p95: 8, max: 8 })
  })
})

function measuredWaits(events: unknown): Array<{ queueWaitMs: number | null; label?: string }> {
  const waits = queueWaits(events)
  expect(waits).not.toBeNull()
  if (!waits) throw new Error('queueWaits returned null')
  return waits
}

describe('serial pump queue wait', () => {
  it('holds the later window until the one ahead finishes, including the other channel', () => {
    const waits = measuredWaits([
      { arrivalMs: 0, serviceMs: 100, label: 'you' },
      { arrivalMs: 40, serviceMs: 50, label: 'them' },
      { arrivalMs: 300, serviceMs: 10, label: 'you-next' }
    ])
    expect(waits.map((row) => row.queueWaitMs)).toEqual([0, 60, 0])
    const both = measuredWaits([
      { arrivalMs: 0, serviceMs: 200 },
      { arrivalMs: 10, serviceMs: 200 }
    ])
    expect(both.map((row) => row.queueWaitMs)).toEqual([0, 190])
  })

  it('keeps input order when two windows arrive together', () => {
    const waits = measuredWaits([
      { arrivalMs: 0, serviceMs: 10, label: 'a' },
      { arrivalMs: 0, serviceMs: 10, label: 'b' }
    ])
    expect(waits.map((row) => [row.label, row.queueWaitMs])).toEqual([
      ['a', 0],
      ['b', 10]
    ])
  })

  it('does not turn a bad service time into zero and does not delay the next window with it', () => {
    expect(queueWaits([])).toEqual([])
    expect(queueWaits(null)).toBeNull()
    const waits = measuredWaits([
      { arrivalMs: 0, serviceMs: -1, label: 'bad' },
      { arrivalMs: 5, serviceMs: 10, label: 'ok' }
    ])
    expect(waits[0]?.queueWaitMs).toBeNull()
    expect(waits[1]?.queueWaitMs).toBe(0)
  })
})

describe('derived caption latency', () => {
  it('adds the hops and refuses a missing one instead of treating it as zero', () => {
    expect(
      firstPartialMs({ emitMs: 640, queueWaitMs: 10, vocabMs: 20, decodeMs: 80, embedMs: 30 })
    ).toBe(780)
    expect(firstPartialMs({ emitMs: 640, queueWaitMs: 10, vocabMs: 20, decodeMs: 80, embedMs: 0 })).toBe(750)
    expect(firstPartialMs({ emitMs: 640, queueWaitMs: 0, vocabMs: 0, decodeMs: 0, embedMs: 0 })).toBe(640)
    expect(firstPartialMs({ emitMs: 640, queueWaitMs: 10, vocabMs: 20, decodeMs: 80 })).toBeNull()
    expect(
      firstPartialMs({ emitMs: 640, queueWaitMs: -1, vocabMs: 20, decodeMs: 80, embedMs: 0 })
    ).toBeNull()
    expect(finalLatencyMs({ afterOffsetMs: 600, queueWaitMs: 0, vocabMs: 5, decodeMs: 100, embedMs: 0 })).toBe(705)
    expect(finalLatencyMs({ afterOffsetMs: 600, queueWaitMs: 0, vocabMs: 5, embedMs: 0 })).toBeNull()
  })
})

describe('speech hop report', () => {
  it('prints UNKNOWN for empty, blank or unreadable input and no made-up latency', () => {
    for (const input of ['', '   \n', '{not json}\n', '\n\n']) {
      const markdown = renderReport(input)
      expect(markdown).toContain('| Group | Metric | n | p50 | p95 | max |')
      expect(markdown).toContain('| (none) | (none) | 0 | UNKNOWN | UNKNOWN | UNKNOWN |')
      expect(markdown).toContain('Machine: UNKNOWN')
      expect(markdown).not.toContain('NaN')
      const rest = markdown
        .replace('| Group | Metric | n | p50 | p95 | max |', '')
        .replace('| (none) | (none) | 0 | UNKNOWN | UNKNOWN | UNKNOWN |', '')
      expect(rest).not.toMatch(/\d/)
    }
  })

  it('aggregates repeats, splits labels, and omits transcript text', () => {
    const secret = 'cedar-lane-status-phrase'
    const markdown = renderReport(
      [
        '{"kind":"machine","chip":"Apple M-test","cores":10,"ram_gb":24}',
        `{"kind":"derived","fixture":"turns-2ch","repeat":1,"first_partial_ms":100,"text":"${secret}"}`,
        '{"kind":"derived","fixture":"turns-2ch","repeat":2,"first_partial_ms":300}',
        '{"kind":"derived","fixture":"short-replies","repeat":1,"first_partial_ms":50}',
        '{"kind":"vocab","entities":300,"cache":"cold","vocab_ms":40}',
        '{"kind":"vocab","entities":300,"cache":"warm","vocab_ms":4}',
        '{"kind":"vocab","entities":1500,"cache":"warm","vocab_ms":9}',
        '{"kind":"dictation","clip":"dictation-2s","thermal":"warm","concurrent_live":false,"release_to_text_ms":20}',
        '{"kind":"dictation","clip":"dictation-2s","thermal":"cold","concurrent_live":true,"release_to_text_ms":90}',
        '{"kind":"translation","lines_per_min":10,"translation_queue_wait_ms":0}',
        '{"kind":"translation","lines_per_min":25,"translation_queue_wait_ms":12}',
        '{"kind":"window","fixture":"turns-2ch","retry_decodes":0}',
        '{"kind":"window","fixture":"turns-2ch","retry_decodes":2}',
        '{"kind":"window","fixture":"turns-2ch","retry_decodes":0}',
        '{"decode_ms":"12"}',
        'not-json'
      ].join('\n')
    )
    expect(markdown).toContain('Machine: Apple M-test, 10 cores, 24 GB')
    expect(markdown).toContain('| kind=derived fixture=turns-2ch | first_partial_ms | 2 | 100 | 300 | 300 |')
    expect(markdown).toContain('| kind=derived fixture=short-replies | first_partial_ms | 1 | 50 | 50 | 50 |')
    expect(markdown).toContain('| kind=vocab entities=300 cache=cold | vocab_ms | 1 | 40 | 40 | 40 |')
    expect(markdown).toContain('| kind=vocab entities=300 cache=warm | vocab_ms | 1 | 4 | 4 | 4 |')
    expect(markdown).toContain('| kind=vocab entities=1500 cache=warm | vocab_ms | 1 | 9 | 9 | 9 |')
    expect(markdown).toContain(
      '| kind=dictation clip=dictation-2s thermal=warm concurrent_live=false | release_to_text_ms | 1 | 20 | 20 | 20 |'
    )
    expect(markdown).toContain(
      '| kind=dictation clip=dictation-2s thermal=cold concurrent_live=true | release_to_text_ms | 1 | 90 | 90 | 90 |'
    )
    expect(markdown).toContain('| kind=translation lines_per_min=10 | translation_queue_wait_ms | 1 | 0 | 0 | 0 |')
    expect(markdown).toContain('| kind=translation lines_per_min=25 | translation_queue_wait_ms | 1 | 12 | 12 | 12 |')
    expect(markdown).toContain('retry_share kind=window fixture=turns-2ch: 0.333 (1/3)')
    expect(markdown).not.toContain(secret)
    expect(markdown).not.toContain('decode_ms | 1 | 12')
    expect(markdown).not.toContain('NaN')
  })

  it('keeps the steady bed and the speech bed in separate worklet rows', () => {
    const steady = renderReport(
      [
        '{"kind":"worklet","fixture":"steady-bed","repeat":1,"worklet_ms_per_audio_s":24}',
        '{"kind":"worklet","fixture":"steady-bed","repeat":2,"worklet_ms_per_audio_s":26}',
        '{"kind":"worklet","fixture":"noisy-bed","repeat":1,"worklet_ms_per_audio_s":0.4}'
      ].join('\n')
    )
    expect(steady).toContain('| kind=worklet fixture=steady-bed | worklet_ms_per_audio_s | 2 | 24 | 26 | 26 |')
    expect(steady).toContain('| kind=worklet fixture=noisy-bed | worklet_ms_per_audio_s | 1 | 0.4 | 0.4 | 0.4 |')
  })

  it('reads CRLF and does not coerce a numeric string into a latency', () => {
    const crlf = '{"fixture":"monologue-20s","decode_ms":10}\r\n{"fixture":"monologue-20s","decode_ms":30}\r\n'
    const markdown = renderReport(crlf)
    expect(markdown).toContain('| fixture=monologue-20s | decode_ms | 2 | 10 | 30 | 30 |')
    const coerced = renderReport('{"fixture":"monologue-20s","decode_ms":"15"}\n')
    expect(coerced).not.toContain('| 15 |')
    expect(coerced).toContain('UNKNOWN')
  })
})
