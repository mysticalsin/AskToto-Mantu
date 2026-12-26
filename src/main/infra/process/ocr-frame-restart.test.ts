import { describe, expect, it } from 'vitest'
import { createOcrFrameParent } from './ocr-frame-parent'

describe('OCR helper restart', () => {
  it('drops a hung read, keeps the caller moving, and waits before the next helper', async () => {
    let clock = 1_000
    let forks = 0
    const killed: number[] = []
    const parent = createOcrFrameParent({
      hangMs: 20,
      now: () => clock,
      fork: () => {
        forks += 1
        const id = forks
        return {
          postMessage() {},
          on() {},
          kill() {
            killed.push(id)
          }
        }
      }
    })
    await expect(parent.readLines('QUJD')).rejects.toThrow('ocr-read-unavailable')
    expect(forks).toBe(1)
    expect(killed).toEqual([1])
    await expect(parent.readLines('QUJD')).rejects.toThrow('ocr-read-unavailable')
    expect(forks).toBe(1)
    clock += 250
    await expect(parent.readLines('QUJD')).rejects.toThrow('ocr-read-unavailable')
    expect(forks).toBe(2)
    parent.stop()
  })

  it('a crash on the way out does not fork again until the backoff has passed', async () => {
    let clock = 0
    let forks = 0
    let exit: ((payload: unknown) => void) | null = null
    const parent = createOcrFrameParent({
      hangMs: 5_000,
      now: () => clock,
      fork: () => {
        forks += 1
        return {
          postMessage() {
            exit?.(undefined)
          },
          on(event: 'message' | 'exit', listener: (payload: unknown) => void) {
            if (event === 'exit') exit = listener
          },
          kill() {}
        }
      }
    })
    await expect(parent.readText('QUJD')).rejects.toThrow('ocr-read-unavailable')
    expect(forks).toBe(1)
    await expect(parent.readText('QUJD')).rejects.toThrow('ocr-read-unavailable')
    expect(forks).toBe(1)
    clock += 250
    const pending = parent.readText('QUJD')
    expect(forks).toBe(2)
    parent.stop()
    await expect(pending).rejects.toThrow('ocr-read-unavailable')
  })

  it('a late reply from a killed helper cannot answer another read or skip the backoff', async () => {
    let forks = 0
    let onMessage: ((message: unknown) => void) | null = null
    const parent = createOcrFrameParent({
      hangMs: 20,
      now: () => 0,
      fork: () => {
        forks += 1
        return {
          postMessage() {},
          on(event: 'message' | 'exit', listener: (payload: unknown) => void) {
            if (event === 'message') onMessage = listener
          },
          kill() {
            onMessage?.({ id: '2', flat: 'stolen from the dead helper', text: { width: 1, height: 1, lines: [] } })
          }
        }
      }
    })
    const settled = async (pending: Promise<unknown>): Promise<string> => {
      try {
        return `resolved:${String(await pending)}`
      } catch (err) {
        return err instanceof Error ? err.message : String(err)
      }
    }
    const first = parent.readLines('QUJD')
    const second = parent.readLines('QUJD')
    const firstReason = await settled(first)
    const secondReason = await settled(second)
    const duringBackoff = await settled(parent.readLines('QUJD'))
    expect(firstReason).toBe('ocr-read-unavailable')
    expect(secondReason).toBe('ocr-read-unavailable')
    expect(duringBackoff).toBe('ocr-read-unavailable')
    expect(firstReason).not.toContain('stolen')
    expect(secondReason).not.toContain('stolen')
    expect(duringBackoff).not.toContain('stolen')
    expect(forks).toBe(1)
    parent.stop()
  })

  it('resolves null when the helper found no text and leaves that helper running', async () => {
    let killed = 0
    let onMessage: ((message: unknown) => void) | null = null
    const parent = createOcrFrameParent({
      fork: () => ({
        postMessage(message: unknown) {
          const id = (message as { id?: string }).id
          onMessage?.({ id, type: 'result', text: null, pictures: [], flat: null, engine: 'rust' })
        },
        on(event: 'message' | 'exit', listener: (payload: unknown) => void) {
          if (event === 'message') onMessage = listener
        },
        kill() {
          killed += 1
        }
      })
    })
    await expect(parent.readLines('QUJD')).resolves.toBeNull()
    await expect(parent.readText('QUJD')).resolves.toBeNull()
    expect(killed).toBe(0)
    expect(parent.lastEngine()).toBe('rust')
    parent.stop()
  })

  it('rejects when the helper replies with an error and does not kill it', async () => {
    let killed = 0
    let onMessage: ((message: unknown) => void) | null = null
    const parent = createOcrFrameParent({
      fork: () => ({
        postMessage(message: unknown) {
          const id = (message as { id?: string }).id
          onMessage?.({ id, type: 'error', flat: 'stolen from the dead helper', engine: 'system' })
        },
        on(event: 'message' | 'exit', listener: (payload: unknown) => void) {
          if (event === 'message') onMessage = listener
        },
        kill() {
          killed += 1
        }
      })
    })
    await expect(parent.readLines('QUJD')).rejects.toThrow('ocr-read-unavailable')
    await expect(parent.readText('QUJD')).rejects.toThrow('ocr-read-unavailable')
    expect(parent.lastEngine()).toBe('unset')
    expect(killed).toBe(0)
    parent.stop()
  })

  it('still resolves null from fingerprint and encode when the helper never answers', async () => {
    let clock = 0
    const parent = createOcrFrameParent({
      hangMs: 20,
      now: () => clock,
      fork: () => ({
        postMessage() {},
        on() {},
        kill() {}
      })
    })
    await expect(parent.fingerprint('QUJD')).resolves.toBeNull()
    clock += 250
    await expect(parent.encode(new Uint8Array([1, 2, 3, 4]), 1, 1, 32)).resolves.toBeNull()
    parent.stop()
  })
})
