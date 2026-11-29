import { describe, expect, it } from 'vitest'
import { createOcrFrameParent } from './ocr-frame-parent'

function child() {
  const modes: Array<string | undefined> = []
  let onMessage: ((message: unknown) => void) | null = null
  return {
    modes,
    postMessage(message: unknown) {
      const body = message as { id?: string; type?: string; mode?: string }
      modes.push(body.mode)
      onMessage?.({
        id: body.id,
        flat: 'sample',
        text: { width: 4, height: 4, lines: [] },
        pictures: [],
        engine: body.type === 'read' ? 'system' : undefined
      })
    },
    on(event: 'message' | 'exit', listener: (message: unknown) => void) {
      if (event === 'message') onMessage = listener
    },
    kill() {}
  }
}

describe('OCR frame parent read mode', () => {
  it('asks the utility process for a fast screen read and an accurate image read', async () => {
    const fake = child()
    const parent = createOcrFrameParent({ fork: () => fake })
    await parent.readLines('QUJD')
    await parent.readText('QUJD')
    expect(fake.modes).toEqual(['fast', 'accurate'])
    expect(parent.lastEngine()).toBe('system')
    parent.stop()
  })

  it('leaves the engine unset until a read replies', () => {
    const parent = createOcrFrameParent({
      fork: () => ({
        postMessage() {},
        on() {},
        kill() {}
      })
    })
    expect(parent.lastEngine()).toBe('unset')
    parent.stop()
  })
})
