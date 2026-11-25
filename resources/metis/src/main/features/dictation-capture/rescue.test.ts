import { describe, expect, it } from 'vitest'
import { createDictationRescue } from './rescue'

function port(over: { failWrite?: boolean; readBack?: string } = {}) {
  let held = 'what the person had copied'
  const writes: string[] = []
  return {
    port: {
      writeText(text: string) {
        if (over.failWrite) throw new Error('denied')
        writes.push(text)
        held = text
      },
      readText: () => over.readBack ?? held
    },
    writes
  }
}

describe('dictation rescue (copy for the person to paste)', () => {
  it('copies the words and says it did', () => {
    const p = port()
    expect(createDictationRescue(p.port).copy('Hello there')).toBe(true)
    expect(p.writes).toEqual(['Hello there'])
  })

  it('copies nothing for empty or blank text, and keeps what the person had copied', () => {
    const p = port()
    const rescue = createDictationRescue(p.port)
    expect(rescue.copy('')).toBe(false)
    expect(rescue.copy('   ')).toBe(false)
    expect(p.writes).toEqual([])
  })

  it('refuses an absurdly long text instead of filling the shared buffer', () => {
    const p = port()
    expect(createDictationRescue(p.port).copy('a'.repeat(200_000))).toBe(false)
    expect(p.writes).toEqual([])
  })

  it('reports a failed write, or one that did not stick, as not copied', () => {
    expect(createDictationRescue(port({ failWrite: true }).port).copy('Hello')).toBe(false)
    expect(createDictationRescue(port({ readBack: 'something else' }).port).copy('Hello')).toBe(false)
  })
})
