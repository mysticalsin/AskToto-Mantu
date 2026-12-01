import { describe, expect, it, vi } from 'vitest'
import { createDictationRefiner } from './refine'
import { createFreshTermSource, type DictationVocabularyEntry } from './term-source'

describe('createDictationRefiner', () => {
  it('repairs a near-miss of a built-in term and keeps ordinary words', () => {
    const refine = createDictationRefiner(() => [])
    expect(refine('send it to Mantue tomorrow')).toBe('send it to Mantu tomorrow')
    expect(refine('hello there')).toBe('hello there')
  })

  it('uses the personal terms the person has, read fresh on every call', () => {
    let terms: string[] = []
    const refine = createDictationRefiner(() => terms)
    expect(refine('ask Zerbiniak about it')).toBe('ask Zerbiniak about it')
    terms = ['Zerbinsky']
    expect(refine('ask Zerbinski about it')).toBe('ask Zerbinsky about it')
  })

  it('prefers the longer learned phrase when two hearings overlap', () => {
    const refine = createDictationRefiner(() => [
      { heard: 'contoso', preferred: 'Contoso' },
      { heard: 'contoso hq', preferred: 'Contoso HQ' }
    ])
    expect(refine('ship the contoso hq plan')).toBe('ship the Contoso HQ plan')
  })

  it('replaces a learned hearing even when the recognizer left it in lowercase', () => {
    const refine = createDictationRefiner(() => [{ heard: 'contoso hq', preferred: 'Contoso HQ' }])
    expect(refine('ship the contoso hq plan')).toBe('ship the Contoso HQ plan')
  })

  it('waits for the dictionary read before it repairs the line', async () => {
    const refine = createDictationRefiner(async () => [{ heard: 'woodgrove', preferred: 'Woodgrove' }])
    expect(await refine('ask woodgrove today')).toBe('ask Woodgrove today')
  })

  it('repairs four hundred short lines inside one second', () => {
    const refine = createDictationRefiner(() => [{ heard: 'contoso hq', preferred: 'Contoso HQ' }])
    const start = performance.now()
    for (let i = 0; i < 400; i++) refine('ship the contoso hq plan tomorrow')
    const ms = performance.now() - start
    console.log(`dictation refine 400x ${ms.toFixed(1)} ms`)
    expect(ms).toBeLessThan(1_000)
  })

  it('leaves a spoken time alone so the pipeline can apply the pinned language', () => {
    const refine = createDictationRefiner(() => [])
    expect(refine('meet at ten thirty')).toBe('meet at ten thirty')
  })

  it('a dictionary read that never finishes still returns the line', async () => {
    vi.useFakeTimers()
    try {
      const refine = createDictationRefiner(() => new Promise<readonly { preferred: string }[]>(() => undefined))
      const pending = refine('plain text')
      let settled = false
      void Promise.resolve(pending).then(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(1_499)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(settled).toBe(true)
      await expect(pending).resolves.toBe('plain text')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a rejected dictionary read leaves the text as it was', async () => {
    const refine = createDictationRefiner(async () => {
      throw new Error('locked')
    })
    expect(await refine('plain text')).toBe('plain text')
  })

  it('never throws: a failing term source leaves the text as it was', () => {
    const refine = createDictationRefiner(() => {
      throw new Error('no terms')
    })
    expect(refine('plain text')).toBe('plain text')
  })
})

describe('createFreshTermSource', () => {
  it('returns the dictionary that is on disk now, including a word added after the previous read', async () => {
    let entries: DictationVocabularyEntry[] = []
    const source = createFreshTermSource(async () => entries)
    expect(await source()).toEqual([])
    entries = [{ heard: 'contoso', preferred: 'Contoso' }]
    expect(await source()).toEqual([{ heard: 'contoso', preferred: 'Contoso' }])
  })

  it('a read that never returns becomes an empty list so the next read can try', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const source = createFreshTermSource(
        () =>
          new Promise<readonly DictationVocabularyEntry[]>((resolve) => {
            calls += 1
            if (calls > 1) resolve([{ heard: 'contoso', preferred: 'Contoso' }])
          })
      )
      const first = source()
      let settled = false
      void Promise.resolve(first).then(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(1_500)
      expect(settled).toBe(true)
      await expect(first).resolves.toEqual([])
      await expect(source()).resolves.toEqual([{ heard: 'contoso', preferred: 'Contoso' }])
    } finally {
      vi.useRealTimers()
    }
  })

  it('two callers in the same moment share one dictionary read', async () => {
    let calls = 0
    const source = createFreshTermSource(async () => {
      calls += 1
      return [{ heard: 'contoso', preferred: 'Contoso' }]
    })
    const first = source()
    const second = source()
    expect(second).toBe(first)
    await expect(first).resolves.toEqual([{ heard: 'contoso', preferred: 'Contoso' }])
    expect(calls).toBe(1)
  })

  it('a failed read is an empty list and the next read is allowed to try again', async () => {
    let fail = true
    const source = createFreshTermSource(async () => {
      if (fail) throw new Error('locked')
      return [{ heard: 'contoso', preferred: 'Contoso' }]
    })
    expect(await source()).toEqual([])
    fail = false
    expect(await source()).toEqual([{ heard: 'contoso', preferred: 'Contoso' }])
  })
})
