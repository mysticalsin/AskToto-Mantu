import { describe, expect, it } from 'vitest'
import { createTurnPreview } from './listen-turn-preview'

function setup() {
  const busy = { current: false }
  const dropped: string[] = []
  const preview = createTurnPreview<'you' | 'them'>(busy, (speaker) => dropped.push(speaker))
  const decode = (speaker: 'you' | 'them', partial = false): void => {
    preview.settle()
    busy.current = true
    preview.decode({ speaker, partial })
  }
  const done = (): void => {
    busy.current = false
    preview.settle()
  }
  return { preview, dropped, decode, done }
}

describe('createTurnPreview', () => {
  it('keeps the preview on screen until the final of its turn is done, then takes it away once', () => {
    const { preview, dropped, decode, done } = setup()
    decode('them', true)
    done()
    expect(dropped).toEqual([])
    decode('them')
    preview.settle()
    expect(dropped).toEqual([])
    done()
    preview.settle()
    expect(dropped).toEqual(['them'])
  })

  it('leaves the other side alone and does nothing before the first window', () => {
    const { preview, dropped, decode, done } = setup()
    preview.settle()
    decode('you', true)
    done()
    decode('them')
    done()
    expect(dropped).toEqual(['them'])
  })
})
