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
  it('forwards a decoded bitmap to the utility process and omits it when main could not decode', async () => {
    const sent: Array<Record<string, unknown>> = []
    let onMessage: ((message: unknown) => void) | null = null
    const parent = createOcrFrameParent({
      fork: () => ({
        postMessage(message: unknown) {
          const body = message as Record<string, unknown>
          sent.push(body)
          onMessage?.({
            id: body.id,
            type: 'result',
            flat: 'sample',
            text: { width: 4, height: 4, lines: [] },
            pictures: [],
            engine: 'rust',
            reason: 'prebuilt'
          })
        },
        on(event: 'message' | 'exit', listener: (message: unknown) => void) {
          if (event === 'message') onMessage = listener
        },
        kill() {}
      })
    })
    const pixels = { data: Uint8Array.from([1, 2, 3, 4]), width: 1, height: 1 }
    await parent.readLines('QUJD', pixels)
    await parent.readAccurate('QUJD', pixels)
    await parent.readText('QUJD')
    expect(sent[0]).toMatchObject({ type: 'read', mode: 'fast', width: 1, height: 1 })
    expect(sent[0]?.bitmap).toBe(pixels.data)
    expect(sent[1]).toMatchObject({ type: 'read', mode: 'accurate', width: 1, height: 1 })
    expect(sent[2]).toMatchObject({ type: 'read', mode: 'accurate' })
    expect(sent[2]?.bitmap).toBeUndefined()
    expect(parent.engineReport().active).toBe('rust')
    parent.stop()
  })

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
