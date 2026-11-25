import { describe, expect, it, vi } from 'vitest'
import type { ForegroundInfo, ForegroundWatcher } from './foreground-watcher'
import { createScreenPreprocess, type ScreenPreprocessDeps } from './screen-preprocess'
import type { ScreenReading } from './features/screen-ocr/screen-layout'

const READING: ScreenReading = {
  text: {
    width: 1920,
    height: 1080,
    lines: [
      { text: 'Quarterly review — revenue by region and next steps', x: 100, y: 100, w: 700, h: 27 },
      { text: 'EMEA grew 12 % while North America was flat this quarter.', x: 100, y: 160, w: 700, h: 14 }
    ]
  },
  pictures: [
    { x: 0.5, y: 0.3, w: 0.4, h: 0.4 },
    { x: 0.05, y: 0.6, w: 0.3, h: 0.3 },
    { x: 0.6, y: 0.8, w: 0.2, h: 0.1 }
  ]
}

/** A minimal engine around the structured reader, with a fake vision model that captions crops. */
function harness(opts: { localReady?: boolean; reading?: ScreenReading | null; activeStreams?: number } = {}) {
  let current: ForegroundInfo | null = null
  const readScreen = vi.fn(async (_shot: { image: string; ocrImage?: string }) =>
    opts.reading === undefined ? READING : opts.reading
  )
  const cropImage = vi.fn((_image: string, region: { x: number }) => `CROP_${region.x}`)
  const prompts: string[] = []
  const fetchImpl = vi.fn(async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { messages: Array<{ content: unknown }> }
    const user = body.messages[1].content as Array<{ type: string; text?: string; image_url?: { url: string } }>
    prompts.push(user[0].text ?? '')
    const image = user[1].image_url?.url ?? ''
    const content = image.includes('CROP_0.5')
      ? 'A bar chart of revenue by region, EMEA highest.'
      : image.includes('CROP_')
        ? 'A video tile showing a person.'
        : 'Full screen caption.'
    return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) } as unknown as Response
  })
  const deps: ScreenPreprocessDeps = {
    getScreenshot: async () => ({
      image: 'VISION_COPY',
      ocrImage: 'OCR_COPY',
      width: 1280,
      height: 720,
      capturedAt: 1,
      dispId: 1,
      displayMismatch: false
    }),
    getSettings: () => ({ backgroundScreenContext: true, localLlm: { enabled: true, modelId: 'qwen3.5-0.8b' } }),
    localReady: () => opts.localReady ?? true,
    authorized: () => true,
    currentDisplayId: () => 1,
    privateViewOn: () => false,
    ensureLocalRuntimeStarted: vi.fn(async () => {}),
    runtime: {
      baseURL: () => 'http://127.0.0.1:9999/v1',
      sessionKey: () => 'k',
      markActivity: vi.fn(),
      beginStream: vi.fn(),
      endStream: vi.fn(),
      activeStreams: () => opts.activeStreams ?? 0
    },
    startWatcher: () => ({ stop: vi.fn(), current: () => current, healthy: () => true }) as unknown as ForegroundWatcher,
    readScreen,
    cropImage,
    extractScreenText: vi.fn(async () => 'should not be used'),
    fetchImpl: fetchImpl as unknown as typeof fetch,
    now: () => 1_000_000,
    log: () => {}
  }
  const sp = createScreenPreprocess(deps)
  sp.refresh()
  current = { windowId: 'w1', pid: 1, title: 't' }
  return { sp, readScreen, cropImage, fetchImpl, prompts, deps }
}

describe('screen preprocess — structured reading with pictures', () => {
  it('reads the sharper OCR copy, captions the two largest pictures on-device and lists the rest', async () => {
    const h = harness()
    await h.sp._test.describeForWindow('w1')
    expect(h.readScreen).toHaveBeenCalledWith(expect.objectContaining({ image: 'VISION_COPY', ocrImage: 'OCR_COPY' }))
    expect(h.deps.extractScreenText).not.toHaveBeenCalled()
    // Crops come from the vision copy, two at most.
    expect(h.cropImage.mock.calls.map((c) => c[0])).toEqual(['VISION_COPY', 'VISION_COPY'])
    expect(h.fetchImpl).toHaveBeenCalledTimes(2)
    expect(h.prompts.every((p) => p.startsWith('This is one picture cut out of my screen'))).toBe(true)
    const text = h.sp._test.peekCache()?.description ?? ''
    expect(text).toContain('Quarterly review')
    expect(text).toContain('Pictures on screen:')
    expect(text).toContain('[50-90%, 30-70%] A bar chart of revenue by region, EMEA highest.')
    expect(text).toContain('[5-35%, 60-90%] A video tile showing a person.')
    expect(text).toContain('[60-80%, 80-90%] picture, chart or video (not described)')
    h.sp.stop()
  })

  it('without the on-device vision model, pictures are listed by position and no model is called', async () => {
    const h = harness({ localReady: false })
    await h.sp._test.describeForWindow('w1')
    expect(h.fetchImpl).not.toHaveBeenCalled()
    const text = h.sp._test.peekCache()?.description ?? ''
    expect(text.match(/picture, chart or video \(not described\)/g)).toHaveLength(3)
    h.sp.stop()
  })

  it('yields to a live user stream: no captions while one is running', async () => {
    const h = harness({ activeStreams: 1 })
    await h.sp._test.describeForWindow('w1')
    expect(h.fetchImpl).not.toHaveBeenCalled()
    h.sp.stop()
  })

  it('a text-poor reading falls back to the full-screen caption, as before OCR existed', async () => {
    const h = harness({ reading: { text: { width: 1920, height: 1080, lines: [] }, pictures: [] } })
    await h.sp._test.describeForWindow('w1')
    expect(h.sp._test.peekCache()?.description).toBe('Full screen caption.')
    h.sp.stop()
  })
})
