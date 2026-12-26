import { describe, expect, it } from 'vitest'
import { BackgroundLines } from './background-lines'

/** Appends that stay on their way until the test settles them. */
function disk() {
  const appends: { text: string; done: () => void; fail: () => void }[] = []
  const lines = new BackgroundLines(
    (text) =>
      new Promise<void>((resolve, reject) => {
        appends.push({ text, done: resolve, fail: () => reject(new Error('no disk')) })
      })
  )
  return { lines, appends, texts: () => appends.map((append) => append.text) }
}

/** Past the event in which the added lines were handed over. */
const nextEvent = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('BackgroundLines', () => {
  it('sends the lines of one event in one append, and each batch after the one before it', async () => {
    const { lines, appends, texts } = disk()
    lines.add('a\n')
    lines.add('b\n')
    await nextEvent()
    lines.add('c\n')
    await nextEvent()
    expect(texts()).toEqual(['a\nb\n'])
    appends[0].done()
    await nextEvent()
    expect(texts()).toEqual(['a\nb\n', 'c\n'])
  })

  it('goes on with the next batch after an append that failed', async () => {
    const { lines, appends, texts } = disk()
    lines.add('a\n')
    await nextEvent()
    appends[0].fail()
    lines.add('b\n')
    await nextEvent()
    expect(texts()).toEqual(['a\n', 'b\n'])
  })

  it('take() hands over what waits and what is on its way, and none of it is written later', async () => {
    const { lines, appends, texts } = disk()
    lines.add('a\n')
    await nextEvent()
    lines.add('b\n')
    expect(lines.take()).toBe('a\nb\n')
    appends[0].done()
    await nextEvent()
    expect(texts()).toEqual(['a\n'])
    expect(lines.take()).toBe('')
  })

  it('settled() waits for the batch on its way', async () => {
    const { lines, appends } = disk()
    lines.add('a\n')
    await nextEvent()
    let settled = false
    const done = lines.settled().then(() => {
      settled = true
    })
    await nextEvent()
    expect(settled).toBe(false)
    appends[0].done()
    await done
    expect(settled).toBe(true)
  })
})
