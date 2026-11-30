import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  ocrRead: vi.fn(),
  extractScreenLines: vi.fn()
}))

vi.mock('electron', () => ({
  nativeImage: undefined
}))

vi.mock('./ocr-native', () => ({
  loadOcrNative: () => ({
    ocrRead: h.ocrRead,
    tileHashes: () => [],
    diffTileHashes: () => [],
    planTiles: () => ({ kind: 'full', tiles: [], x: 0, y: 0, w: 0, h: 0 }),
    rememberTile: () => undefined,
    recallTile: () => null,
    resetTileCache: () => undefined,
    bufferBytes: () => 0,
    engineKind: () => 'vision'
  })
}))

vi.mock('../../mac-helper', () => ({
  extractScreenLines: (...args: unknown[]) => h.extractScreenLines(...args)
}))

vi.mock('./win-ocr', () => ({
  winOcrHelperPresent: () => false,
  createWinOcrReader: () => ({
    read: vi.fn(),
    readLines: vi.fn(),
    stop: vi.fn()
  })
}))

interface HostPort {
  on(event: string, listener: (event: unknown) => void): void
  postMessage(message: Record<string, unknown>): void
  start(): void
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve))
}

async function boot(): Promise<{
  messages: Record<string, unknown>[]
  send(body: Record<string, unknown>): void
}> {
  vi.resetModules()
  const messages: Record<string, unknown>[] = []
  let onMessage: ((event: unknown) => void) | null = null
  const port: HostPort = {
    on(_event, listener) {
      onMessage = listener
    },
    postMessage(message) {
      messages.push(message)
    },
    start() {}
  }
  ;(process as NodeJS.Process & { parentPort?: HostPort }).parentPort = port
  await import('../../ocr-frame-host')
  return {
    messages,
    send(body) {
      onMessage?.(body)
    }
  }
}

describe('ocr frame host reads with a bitmap when nativeImage is missing', () => {
  afterEach(() => {
    delete (process as NodeJS.Process & { parentPort?: unknown }).parentPort
    vi.resetModules()
    h.ocrRead.mockReset()
    h.extractScreenLines.mockReset()
  })

  it('reports the Rust engine and reads the supplied bitmap off main', async () => {
    h.ocrRead.mockImplementation((_pixels: Buffer, width: number, height: number, mode: string) => ({
      ok: true,
      code: 'ok',
      width,
      height,
      lines:
        mode === 'accurate'
          ? [{ text: 'Quarterly revenue review notes for the board', x: 4, y: 4, w: 80, h: 12, confidence: 0.95 }]
          : [],
      cache: 'full',
      engine: 'vision'
    }))
    const host = await boot()
    expect(host.messages[0]).toMatchObject({ type: 'engine', engine: 'rust' })
    const bitmap = new Uint8Array(64 * 64 * 4)
    host.send({ type: 'read', id: '7', image: 'abc', mode: 'fast', bitmap, width: 64, height: 64 })
    await flush()
    const reply = host.messages.find((message) => message.id === '7')
    expect(h.ocrRead).toHaveBeenCalledTimes(1)
    expect(h.ocrRead.mock.calls[0]?.[3]).toBe('fast')
    expect(h.extractScreenLines).not.toHaveBeenCalled()
    expect(reply).toMatchObject({ engine: 'rust', text: { width: 64, height: 64, lines: [] } })
  })

  it('uses the system helper when the read has no bitmap and no nativeImage', async () => {
    h.extractScreenLines.mockResolvedValue({
      width: 32,
      height: 32,
      lines: [{ text: 'Visible menu text on the primary display today', x: 1, y: 1, w: 20, h: 8 }]
    })
    const host = await boot()
    host.send({ type: 'read', id: '8', image: 'abc', mode: 'fast' })
    await flush()
    const reply = host.messages.find((message) => message.id === '8')
    expect(h.ocrRead).not.toHaveBeenCalled()
    if (process.platform === 'darwin') {
      expect(h.extractScreenLines).toHaveBeenCalledWith('abc')
      expect(reply).toMatchObject({ engine: 'system', text: { width: 32, height: 32 } })
    } else {
      expect(reply).toMatchObject({ engine: 'system', text: null })
    }
  })
})
