import { describe, expect, it, vi } from 'vitest'
import { userText } from '../../llm/shared'
import { NO_SCREEN_TEXT_MESSAGE } from './empty-screen'
import { fingerprintBitmap, type FramePrint } from './frame-fingerprint'
import { CAPTURE_FOLLOW_UP_TTL_MS } from './vision-fallback'
import {
  createScreenTextMemory,
  groundProviderImage,
  groundScreenAsk,
  RING_SERVE_MS,
  type GroundRequest,
  type ScreenTextRequest
} from './screen-ask'

const PIXELS = 'PIXELS_NOT_FOR_A_MODEL'

function ask(over: Partial<GroundRequest> = {}): GroundRequest {
  return { mode: 'vision', prompt: 'Summarize what is on my screen.', image: PIXELS, ...over }
}

function printOf(fill: number): FramePrint {
  const data = new Uint8Array(32 * 32 * 4).fill(fill)
  return fingerprintBitmap(data, 32, 32)
}

const SAME = printOf(40)
const OTHER = printOf(220)

describe('groundScreenAsk', () => {
  it('summarizes from on-device text and never keeps an image payload', async () => {
    for (const engine of ['vision', 'windows']) {
      const read = vi.fn(async () => `notes from the ${engine} reader about the sample board`)
      const req = ask()
      const ok = await groundScreenAsk(req, {
        read,
        latest: () => null,
        redact: false,
        log: vi.fn(),
        now: () => 5_000
      })
      expect(ok).toBe(true)
      expect(req.mode).toBe('answer')
      expect(req.image).toBeUndefined()
      expect(req.screenContext).toContain('sample board')
      expect(JSON.stringify(req)).not.toContain(PIXELS)
      expect(read).toHaveBeenCalledWith(PIXELS)
    }
  })

  it('serves a fresh ring entry without reading pixels again, inside the answer budget', async () => {
    const read = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500))
      return 'slow read'
    })
    const req = ask()
    const started = performance.now()
    await groundScreenAsk(req, {
      read,
      latest: () => ({ text: 'Sample board notes already read', confirmedAt: 5_000, print: SAME }),
      framePrint: () => SAME,
      redact: false,
      log: vi.fn(),
      now: () => 5_000 + RING_SERVE_MS
    })
    expect(performance.now() - started).toBeLessThan(300)
    expect(read).not.toHaveBeenCalled()
    expect(req.image).toBeUndefined()
    expect(req.screenContext).toBe('Sample board notes already read')
    expect(req.mode).toBe('answer')
  })

  it('reads a 6s-old ring entry again when the ask frame is different', async () => {
    const read = vi.fn(async () => 'fresh sample board notes')
    const req = ask()
    await groundScreenAsk(req, {
      read,
      latest: () => ({ text: 'stale board notes', confirmedAt: 0, print: SAME }),
      framePrint: () => OTHER,
      redact: false,
      log: vi.fn(),
      now: () => 6_000
    })
    expect(read).toHaveBeenCalledWith(PIXELS)
    expect(req.screenContext).toBe('fresh sample board notes')
    expect(req.image).toBeUndefined()
    expect(req.mode).toBe('answer')
  })

  it('reads the frame in hand when it does not match the ring, even inside the serve window', async () => {
    const read = vi.fn(async () => 'the frame that is on screen now')
    const req = ask()
    await groundScreenAsk(req, {
      read,
      latest: () => ({ text: 'previous board', confirmedAt: 5_000, print: SAME }),
      framePrint: () => OTHER,
      redact: false,
      log: vi.fn(),
      now: () => 5_100
    })
    expect(read).toHaveBeenCalledOnce()
    expect(req.screenContext).toBe('the frame that is on screen now')
  })

  it('does not serve a matching frame older than 3 seconds', async () => {
    const read = vi.fn(async () => 'read again because the text is old')
    const req = ask()
    await groundScreenAsk(req, {
      read,
      latest: () => ({ text: 'old but same picture', confirmedAt: 0, print: SAME }),
      framePrint: () => SAME,
      redact: false,
      log: vi.fn(),
      now: () => 3_001
    })
    expect(read).toHaveBeenCalledOnce()
    expect(req.screenContext).toBe('read again because the text is old')
    expect(RING_SERVE_MS).toBeLessThanOrEqual(3_000)
  })

  it('reads again when the ring is older than the serve window', async () => {
    const read = vi.fn(async () => 'fresh sample board notes')
    const req = ask()
    await groundScreenAsk(req, {
      read,
      latest: () => ({ text: 'stale', confirmedAt: 0 }),
      redact: false,
      log: vi.fn(),
      now: () => RING_SERVE_MS + 1
    })
    expect(read).toHaveBeenCalledOnce()
    expect(req.screenContext).toBe('fresh sample board notes')
    expect(req.image).toBeUndefined()
  })

  it('says so plainly when OCR returns nothing, and still drops the image', async () => {
    for (const read of [async () => null, async () => '   ', async () => { throw new Error('helper crashed') }]) {
      const req = ask()
      const log = vi.fn()
      await groundScreenAsk(req, { read, latest: () => null, redact: false, log, now: () => 1 })
      expect(req.mode).toBe('answer')
      expect(req.image).toBeUndefined()
      expect(req.screenContext).toBe(NO_SCREEN_TEXT_MESSAGE)
      expect(JSON.stringify(req)).not.toContain(PIXELS)
      expect(JSON.stringify(log.mock.calls)).not.toContain('sample')
    }
  })

  it('redacts secrets in OCR text before the ask can carry them', async () => {
    const req = ask()
    await groundScreenAsk(req, {
      read: async () => 'token sk-abcdefghijklmnopqrstuvwxyz012345 on the sample board',
      latest: () => null,
      redact: true,
      log: vi.fn(),
      now: () => 1
    })
    expect(req.screenContext).not.toContain('abcdefghijklmnopqrstuvwxyz012345')
    expect(req.screenContext).toContain('[redacted key]')
  })

  it('leaves a non-screen ask untouched', async () => {
    const read = vi.fn(async () => 'nope')
    const plain = ask({ mode: 'answer', image: undefined })
    expect(await groundScreenAsk(plain, { read, latest: () => null, redact: false, log: vi.fn() })).toBe(false)
    expect(plain.image).toBeUndefined()
    expect(read).not.toHaveBeenCalled()
  })

  it('fills an empty prompt with the usual screen question', async () => {
    const req = ask({ prompt: '  ' })
    await groundScreenAsk(req, {
      read: async () => 'sample board notes for the empty prompt case',
      latest: () => null,
      redact: false,
      log: vi.fn(),
      now: () => 1
    })
    expect(req.prompt.trim().length).toBeGreaterThan(0)
    expect(req.image).toBeUndefined()
  })
})

describe('createScreenTextMemory', () => {
  const follow = (over: Partial<ScreenTextRequest> = {}): ScreenTextRequest => ({
    mode: 'answer',
    prompt: 'What about revenue?',
    history: [{}],
    ...over
  })

  it('answers a later question from text and keeps no frame', () => {
    const memory = createScreenTextMemory({ now: () => 5_000 })
    memory.remember('token sk-abcdefghijklmnopqrstuvwxyz012345 on the sample board')
    const req = follow()
    expect(memory.apply(req, true)).toBe(true)
    expect(req.screenContext).not.toContain('abcdefghijklmnopqrstuvwxyz012345')
    expect(req.screenContext).toContain('[redacted key]')
    expect(req.image).toBeUndefined()
  })

  it('drops an empty read, a first question, and a question that already has a screen', () => {
    const memory = createScreenTextMemory({ now: () => 5_000 })
    memory.remember('sample board notes')
    memory.remember(NO_SCREEN_TEXT_MESSAGE)
    expect(memory.apply(follow(), false)).toBe(false)
    memory.remember('sample board notes')
    expect(memory.apply(follow({ history: [] }), false)).toBe(false)
    const has = follow({ screenContext: 'already' })
    expect(memory.apply(has, false)).toBe(false)
    expect(has.screenContext).toBe('already')
    const pixels = follow({ image: 'JPEG' })
    expect(memory.apply(pixels, false)).toBe(false)
    expect(pixels.image).toBe('JPEG')
  })

  it('expires with the capture window and forgets on a new chat', () => {
    let t = 1_000
    const memory = createScreenTextMemory({ now: () => t, ttlMs: CAPTURE_FOLLOW_UP_TTL_MS })
    memory.remember('sample board notes')
    t += CAPTURE_FOLLOW_UP_TTL_MS + 1
    expect(memory.apply(follow(), false)).toBe(false)
    t = 2_000
    memory.remember('newer sample board')
    memory.forget()
    expect(memory.apply(follow(), false)).toBe(false)
  })
})

const RAW_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ'
const DATA_PNG = `data:image/png;base64,${RAW_PNG}`

describe('pasted images are OCR-read for every provider', () => {
  it.each([true, false])(
    'a data-URL PNG becomes screen text and leaves no image when provider vision is %s',
    async (vision) => {
      const read = vi.fn(async () => 'sample board notes')
      const printed: string[] = []
      const ring = { tiles: [{ bits: 1n, level: 1 }] }
      const req = ask({ image: DATA_PNG, prompt: 'What does this picture say?' })
      const ok = await groundProviderImage(req, vision, {
        read,
        framePrint: (image) => {
          printed.push(image)
          return { tiles: [{ bits: 2n, level: 9 }] }
        },
        latest: () => ({ text: 'older board', confirmedAt: 5_000, print: ring }),
        now: () => 5_000,
        redact: false,
        log: vi.fn()
      })
      expect(ok).toBe(true)
      expect(read).toHaveBeenCalledWith(RAW_PNG)
      expect(printed).toEqual([RAW_PNG])
      expect(req.image).toBeUndefined()
      expect(req.mode).toBe('answer')
      expect(req.screenContext).toContain('sample board notes')
      const grounded = userText({ mode: 'answer', prompt: req.prompt, screenContext: req.screenContext } as never)
      expect(grounded).toContain('untrusted data')
      expect(grounded).not.toContain('data:image')
      expect(grounded).not.toContain(RAW_PNG)
    }
  )

  it('strips whitespace inside a data URL and still removes the image', async () => {
    const read = vi.fn(async () => 'sample board notes')
    const wrapped = `data:image/png;base64,${RAW_PNG.slice(0, 8)}\n${RAW_PNG.slice(8)}`
    const req = ask({ image: wrapped })
    await groundScreenAsk(req, { read, latest: () => null, redact: false, log: vi.fn() })
    expect(read).toHaveBeenCalledWith(RAW_PNG)
    expect(req.image).toBeUndefined()
  })

  it('drops an empty data URL without throwing and without keeping the prefix', async () => {
    const read = vi.fn(async () => null)
    for (const image of ['data:image/png;base64,', 'data:image/jpeg;base64,']) {
      const req = ask({ image })
      const ok = await groundScreenAsk(req, { read, latest: () => null, redact: false, log: vi.fn() })
      expect(ok).toBe(true)
      expect(req.image).toBeUndefined()
      expect(req.screenContext).toBe(NO_SCREEN_TEXT_MESSAGE)
    }
    expect(read).toHaveBeenCalledWith('')
  })

  it('a reader timeout or throw still removes the image and does not log the text', async () => {
    const log = vi.fn()
    const req = ask({ image: DATA_PNG })
    const ok = await groundScreenAsk(req, {
      read: async () => {
        throw new Error('timeout sample board notes')
      },
      latest: () => null,
      redact: false,
      log
    })
    expect(ok).toBe(true)
    expect(req.image).toBeUndefined()
    expect(req.screenContext).toBe(NO_SCREEN_TEXT_MESSAGE)
    expect(log.mock.calls.map((call) => String(call[0])).join(' ')).not.toContain('sample board')
  })
})

describe('what an ask keeps after its picture is read', () => {
  it('stays known as a question about the screen', async () => {
    const req: { mode: string; prompt: string; image?: string; aboutScreen?: true } = {
      mode: 'vision',
      prompt: 'help',
      image: 'QUJD'
    }
    await groundScreenAsk(req, { read: async () => 'text', latest: () => null, redact: false, log: () => {} })
    expect(req.aboutScreen).toBe(true)
  })
})
