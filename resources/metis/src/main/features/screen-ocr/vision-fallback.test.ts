import { describe, expect, it, vi } from 'vitest'
import { answerFromScreenText, createOcrCopyMemory, type VisionFallbackRequest } from './vision-fallback'

const SCREEN_TEXT = "Text visible on the user's screen:\nQuarterly review\nRevenue grew 12 % in Europe"

function ask(over: Partial<VisionFallbackRequest> = {}): VisionFallbackRequest {
  return { mode: 'vision', prompt: 'Summarise this', image: 'JPEGBASE64', ...over }
}

function deps(over: { read?: (image: string) => Promise<string | null>; redact?: boolean } = {}) {
  return { read: vi.fn(async (_image: string) => SCREEN_TEXT as string | null), redact: false, log: vi.fn(), ...over }
}

describe('answerFromScreenText: a screenshot ask for a provider that cannot read images', () => {
  it('turns the ask into an answer-mode ask grounded in the on-device text and drops the image', async () => {
    const req = ask()
    const d = deps()
    expect(await answerFromScreenText(req, d)).toBe(true)
    expect(d.read).toHaveBeenCalledWith('JPEGBASE64')
    expect(req.mode).toBe('answer')
    expect(req.image).toBeUndefined()
    expect(req.screenContext).toBe(SCREEN_TEXT)
    expect(req.prompt).toBe('Summarise this')
  })

  it('keeps the request untouched when nothing was read, so the existing failover or error path runs', async () => {
    for (const text of [null, '']) {
      const req = ask()
      expect(await answerFromScreenText(req, deps({ read: async () => text }))).toBe(false)
      expect(req).toEqual(ask())
    }
  })

  it('keeps the request untouched when the reader throws, and never logs the screen text', async () => {
    const req = ask()
    const d = deps({
      read: async () => {
        throw new Error('helper crashed')
      }
    })
    expect(await answerFromScreenText(req, d)).toBe(false)
    expect(req).toEqual(ask())
    expect(JSON.stringify(d.log.mock.calls)).not.toContain('Quarterly')
  })

  it('does nothing for an ask without an image or outside vision mode', async () => {
    const d = deps()
    const noImage = ask({ image: undefined })
    const answer = ask({ mode: 'answer' })
    expect(await answerFromScreenText(noImage, d)).toBe(false)
    expect(await answerFromScreenText(answer, d)).toBe(false)
    expect(d.read).not.toHaveBeenCalled()
    expect(answer.image).toBe('JPEGBASE64')
  })

  it('redacts secrets in the screen text when redaction is on, like the ambient screen path', async () => {
    const req = ask()
    await answerFromScreenText(
      req,
      deps({ redact: true, read: async () => 'token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 on screen' })
    )
    expect(req.screenContext).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789')
  })

  it('gives a blank prompt the same default question a screenshot ask gets', async () => {
    const req = ask({ prompt: '   ' })
    await answerFromScreenText(req, deps())
    expect(req.prompt).toBe('What is on my screen right now? Help me with it.')
  })

  it('does not leave an earlier screenContext in place when it replaces it', async () => {
    const req = ask({ screenContext: 'stale ambient text' })
    await answerFromScreenText(req, deps())
    expect(req.screenContext).toBe(SCREEN_TEXT)
  })
})

describe('createOcrCopyMemory: the sharper OCR copy of the last capture, main-only', () => {
  it('returns the copy for the exact frame it was remembered with, once', () => {
    const memory = createOcrCopyMemory({ now: () => 1_000 })
    memory.remember('frame-a', 'sharp-a')
    expect(memory.take('frame-a')).toBe('sharp-a')
    expect(memory.take('frame-a')).toBeUndefined()
  })

  it('does not return a copy for a different frame', () => {
    const memory = createOcrCopyMemory({ now: () => 1_000 })
    memory.remember('frame-a', 'sharp-a')
    expect(memory.take('frame-b')).toBeUndefined()
  })

  it('keeps one slot only: a newer capture replaces the older one', () => {
    const memory = createOcrCopyMemory({ now: () => 1_000 })
    memory.remember('frame-a', 'sharp-a')
    memory.remember('frame-b', 'sharp-b')
    expect(memory.take('frame-a')).toBeUndefined()
    expect(memory.take('frame-b')).toBe('sharp-b')
  })

  it('forgets after a minute, and on demand', () => {
    let t = 0
    const memory = createOcrCopyMemory({ now: () => t })
    memory.remember('frame-a', 'sharp-a')
    t = 61_000
    expect(memory.take('frame-a')).toBeUndefined()
    memory.remember('frame-c', 'sharp-c')
    memory.forget()
    expect(memory.take('frame-c')).toBeUndefined()
  })

  it('remembers nothing when there is no sharper copy', () => {
    const memory = createOcrCopyMemory({ now: () => 0 })
    memory.remember('frame-a', undefined)
    expect(memory.take('frame-a')).toBeUndefined()
  })
})
