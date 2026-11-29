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
    expect(parent.engineReport()).toEqual({ active: 'unset', reason: null })
    parent.stop()
  })

  it('records a system fallback reported before the read result', async () => {
    let onMessage: ((message: unknown) => void) | null = null
    const parent = createOcrFrameParent({
      fork: () => ({
        postMessage(message: unknown) {
          const body = message as { id?: string }
          onMessage?.({ type: 'engine', engine: 'system', reason: 'empty' })
          onMessage?.({
            id: body.id,
            type: 'result',
            flat: 'sample',
            text: { width: 2, height: 2, lines: [] },
            pictures: []
          })
        },
        on(event: 'message' | 'exit', listener: (message: unknown) => void) {
          if (event === 'message') onMessage = listener
        },
        kill() {}
      })
    })
    await parent.readLines('QUJD')
    expect(parent.lastEngine()).toBe('system')
    expect(parent.engineReport()).toEqual({ active: 'system', reason: 'empty' })
    parent.stop()
  })

  it('records the reason on a read reply and ignores a reason that is not a string', async () => {
    let onMessage: ((message: unknown) => void) | null = null
    const parent = createOcrFrameParent({
      fork: () => ({
        postMessage(message: unknown) {
          const body = message as { id?: string; mode?: string }
          onMessage?.({
            id: body.id,
            type: 'result',
            flat: 'sample',
            text: { width: 2, height: 2, lines: [] },
            pictures: [],
            engine: body.mode === 'accurate' ? 'rust' : 'system',
            reason: body.mode === 'accurate' ? 'prebuilt' : 12
          })
        },
        on(event: 'message' | 'exit', listener: (message: unknown) => void) {
          if (event === 'message') onMessage = listener
        },
        kill() {}
      })
    })
    await parent.readLines('QUJD')
    expect(parent.engineReport()).toEqual({ active: 'system', reason: 'load' })
    await parent.readText('QUJD')
    expect(parent.engineReport()).toEqual({ active: 'rust', reason: 'prebuilt' })
    parent.stop()
  })

  it('drops a reason that is not an engine code', async () => {
    let onMessage: ((message: unknown) => void) | null = null
    let step = 0
    const replies = [
      { engine: 'system', reason: 'gate' },
      { engine: 'system', reason: 'not-an-engine-code' },
      { engine: 'rust', reason: 'rust' }
    ]
    const parent = createOcrFrameParent({
      fork: () => ({
        postMessage(message: unknown) {
          const body = message as { id?: string }
          const pick = replies[step++]
          onMessage?.({
            id: body.id,
            type: 'result',
            flat: 'sample',
            text: { width: 2, height: 2, lines: [] },
            pictures: [],
            engine: pick?.engine,
            reason: pick?.reason
          })
        },
        on(event: 'message' | 'exit', listener: (message: unknown) => void) {
          if (event === 'message') onMessage = listener
        },
        kill() {}
      })
    })
    await parent.readLines('QUJD')
    expect(parent.engineReport()).toEqual({ active: 'system', reason: 'gate' })
    await parent.readLines('QUJD')
    expect(parent.engineReport()).toEqual({ active: 'system', reason: 'load' })
    await parent.readText('QUJD')
    expect(parent.engineReport()).toEqual({ active: 'rust', reason: 'prebuilt' })
    parent.stop()
  })

  it('keeps fallback when that read used the system engine', async () => {
    let onMessage: ((message: unknown) => void) | null = null
    const parent = createOcrFrameParent({
      fork: () => ({
        postMessage(message: unknown) {
          const body = message as { id?: string }
          onMessage?.({
            id: body.id,
            type: 'result',
            flat: 'sample',
            text: { width: 2, height: 2, lines: [] },
            pictures: [],
            engine: 'system',
            reason: 'fallback'
          })
        },
        on(event: 'message' | 'exit', listener: (message: unknown) => void) {
          if (event === 'message') onMessage = listener
        },
        kill() {}
      })
    })
    await parent.readLines('QUJD')
    expect(parent.lastEngine()).toBe('system')
    expect(parent.engineReport()).toEqual({ active: 'system', reason: 'fallback' })
    parent.stop()
  })
})
