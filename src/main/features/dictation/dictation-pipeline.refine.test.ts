import { describe, expect, it } from 'vitest'
import { runDictationPipeline } from './dictation-pipeline'

describe('runDictationPipeline refine', () => {
  it('applies the repair before cleanup, keeps the raw text as revision 1 and still passes the no-invention check', () => {
    const piped = runDictationPipeline('send it to mantue tomorrow', {
      refine: (text) => text.replace('mantue', 'Mantu')
    })
    expect(piped.kind).toBe('text')
    if (piped.kind !== 'text') return
    expect(piped.text).toBe('Send it to Mantu tomorrow')
    expect(piped.revisions.raw).toBe('send it to mantue tomorrow')
  })

  it('ignores a repair that throws or returns nothing', () => {
    const boom = runDictationPipeline('hello there', {
      refine: () => {
        throw new Error('x')
      }
    })
    const empty = runDictationPipeline('hello there', { refine: () => '  ' })
    expect(boom.kind === 'text' && boom.text).toBe('Hello there')
    expect(empty.kind === 'text' && empty.text).toBe('Hello there')
  })

  it('does not rescue silence: a wrapper stays dropped', () => {
    expect(runDictationPipeline('[BLANK_AUDIO]', { refine: () => 'hello' })).toEqual({ kind: 'dropped', reason: 'wrapper' })
  })
})
