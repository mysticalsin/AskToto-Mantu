import { describe, expect, it, vi } from 'vitest'
import {
  answerFromScreenText,
  createOcrCopyMemory,
  groundScreenshotAsk,
  type VisionFallbackRequest
} from './vision-fallback'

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

describe('groundScreenshotAsk: the frame never stays for a model to read', () => {
  it('drops the frame when this computer has no reader and does not call the reader', async () => {
    const req = ask()
    const d = deps()
    expect(await groundScreenshotAsk(req, { ...d, hasReader: false })).toBe('no-engine')
    expect(d.read).not.toHaveBeenCalled()
    expect(req.image).toBeUndefined()
    expect(req.mode).toBe('vision')
  })

  it('turns a readable frame into answer context and drops the image', async () => {
    const req = ask()
    const d = deps()
    expect(await groundScreenshotAsk(req, { ...d, hasReader: true })).toBe('grounded')
    expect(req.mode).toBe('answer')
    expect(req.image).toBeUndefined()
    expect(req.screenContext).toBe(SCREEN_TEXT)
  })

  it('drops the frame when the reader finds nothing, so Dust is not asked to look', async () => {
    const req = ask()
    expect(await groundScreenshotAsk(req, { ...deps({ read: async () => null }), hasReader: true })).toBe('empty')
    expect(req.image).toBeUndefined()
    expect(req.screenContext).toBeUndefined()
  })
})

describe('groundScreenshotAsk: the frame never stays for a model to read', () => {
  it('drops the frame when this computer has no reader and does not call the reader', async () => {
    const req = ask()
    const d = deps()
    expect(await groundScreenshotAsk(req, { ...d, hasReader: false })).toBe('no-engine')
    expect(d.read).not.toHaveBeenCalled()
    expect(req.image).toBeUndefined()
    expect(req.mode).toBe('vision')
  })

  it('turns a readable frame into answer context and drops the image', async () => {
    const req = ask()
    const d = deps()
    expect(await groundScreenshotAsk(req, { ...d, hasReader: true })).toBe('grounded')
    expect(req.mode).toBe('answer')
    expect(req.image).toBeUndefined()
    expect(req.screenContext).toBe(SCREEN_TEXT)
  })

  it('drops the frame when the reader finds nothing, so Dust is not asked to look', async () => {
    const req = ask()
    expect(await groundScreenshotAsk(req, { ...deps({ read: async () => null }), hasReader: true })).toBe('empty')
    expect(req.image).toBeUndefined()
    expect(req.screenContext).toBeUndefined()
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

// F10 (P1): "What does the document on my screen say about revenue?" asked after a capture, in the same thread,
// answered "I can't see your screen". The last capture rides along as on-device text for a short window.
import { CAPTURE_FOLLOW_UP_TTL_MS, createCaptureFollowUp } from './vision-fallback'

describe('createCaptureFollowUp: the last capture as context for follow-ups in the same thread', () => {
  const followUp = (over: Record<string, unknown> = {}) => ({
    mode: 'answer',
    prompt: 'What does the document on my screen say about revenue?',
    history: [{ role: 'user', content: 'Summarise this' }],
    ...over
  })
  const fdeps = (over: Record<string, unknown> = {}) => ({
    read: vi.fn(async (_image: string) => SCREEN_TEXT as string | null),
    redact: false,
    blocked: false,
    log: vi.fn(),
    ...over
  })

  it('grounds a follow-up in the last capture text, and keeps the image out of the request', async () => {
    const memory = createCaptureFollowUp()
    memory.record({ mode: 'vision', image: 'JPEG' })
    const req = followUp() as Parameters<typeof memory.apply>[0]
    const d = fdeps()
    expect(await memory.apply(req, d)).toBe(true)
    expect(d.read).toHaveBeenCalledWith('JPEG')
    expect(req.screenContext).toBe(SCREEN_TEXT)
    expect(req.image).toBeUndefined()
    expect(req.mode).toBe('answer')
  })

  it('reads the sharper OCR copy of the capture when one was held', async () => {
    const memory = createCaptureFollowUp()
    memory.record({ mode: 'vision', image: 'JPEG' }, 'SHARP')
    const d = fdeps()
    await memory.apply(followUp() as Parameters<typeof memory.apply>[0], d)
    expect(d.read).toHaveBeenCalledWith('SHARP')
  })

  it('only follows up inside the thread: a first question (no history) gets nothing', async () => {
    const memory = createCaptureFollowUp()
    memory.record({ mode: 'vision', image: 'JPEG' })
    const req = followUp({ history: [] }) as Parameters<typeof memory.apply>[0]
    expect(await memory.apply(req, fdeps())).toBe(false)
    expect(req.screenContext).toBeUndefined()
  })

  it('expires after the window', async () => {
    let t = 1_000
    const memory = createCaptureFollowUp({ now: () => t })
    memory.record({ mode: 'vision', image: 'JPEG' })
    t += CAPTURE_FOLLOW_UP_TTL_MS + 1
    const d = fdeps()
    expect(await memory.apply(followUp() as Parameters<typeof memory.apply>[0], d)).toBe(false)
    expect(d.read).not.toHaveBeenCalled()
  })

  it('is dropped by forget (New chat) and replaced by a newer capture', async () => {
    const memory = createCaptureFollowUp()
    memory.record({ mode: 'vision', image: 'OLD' })
    memory.forget()
    expect(await memory.apply(followUp() as Parameters<typeof memory.apply>[0], fdeps())).toBe(false)
    memory.record({ mode: 'vision', image: 'OLD' })
    memory.record({ mode: 'vision', image: 'NEW' })
    const d = fdeps()
    await memory.apply(followUp() as Parameters<typeof memory.apply>[0], d)
    expect(d.read).toHaveBeenCalledWith('NEW')
  })

  it('stays out of Private View and leaves an ask that already has a screen alone', async () => {
    const memory = createCaptureFollowUp()
    memory.record({ mode: 'vision', image: 'JPEG' })
    expect(await memory.apply(followUp() as Parameters<typeof memory.apply>[0], fdeps({ blocked: true }))).toBe(false)
    const has = followUp({ screenContext: 'already' }) as Parameters<typeof memory.apply>[0]
    expect(await memory.apply(has, fdeps())).toBe(false)
    expect(has.screenContext).toBe('already')
  })

  it('redacts secrets like the capture path, never logs the text, and records nothing from a non-capture ask', async () => {
    const memory = createCaptureFollowUp()
    memory.record({ mode: 'answer', image: 'IGNORED' })
    expect(await memory.apply(followUp() as Parameters<typeof memory.apply>[0], fdeps())).toBe(false)
    memory.record({ mode: 'vision', image: 'JPEG' })
    const req = followUp() as Parameters<typeof memory.apply>[0]
    const d = fdeps({ redact: true, read: async () => 'key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 here' })
    await memory.apply(req, d)
    expect(req.screenContext).not.toContain('sk-ant-api03-abcdefghijklmnop')
    expect(JSON.stringify(d.log.mock.calls)).not.toContain('key ')
  })

  it('does nothing when the reader finds no text or throws', async () => {
    const memory = createCaptureFollowUp()
    memory.record({ mode: 'vision', image: 'JPEG' })
    for (const read of [async () => null, async () => { throw new Error('down') }]) {
      const req = followUp() as Parameters<typeof memory.apply>[0]
      expect(await memory.apply(req, fdeps({ read }))).toBe(false)
      expect(req.screenContext).toBeUndefined()
    }
  })
})
