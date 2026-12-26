import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  stop: vi.fn()
}))

vi.mock('electron', () => ({
  nativeImage: {
    createFromBitmap: vi.fn(),
    createFromBuffer: vi.fn()
  }
}))

vi.mock('./win-ocr', () => ({
  winOcrHelperPresent: () => true,
  createWinOcrReader: () => ({
    read: vi.fn(),
    readLines: vi.fn(),
    stop: h.stop
  })
}))

vi.mock('./ocr-native', () => ({
  loadOcrNative: () => null
}))

vi.mock('../../mac-helper', () => ({
  extractScreenLines: vi.fn(async () => null)
}))

const REAL_PLATFORM = process.platform

describe('ocr-frame-host Windows OCR shutdown cleanup', () => {
  let handlers: Map<string, () => void>
  let onceSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.resetModules()
    h.stop.mockReset()
    handlers = new Map()
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    onceSpy = vi.spyOn(process, 'once').mockImplementation(((event: string | symbol, listener: () => void) => {
      if (event === 'SIGTERM' || event === 'disconnect') {
        handlers.set(event, listener)
      }
      return process
    }) as typeof process.once)
  })

  afterEach(() => {
    onceSpy.mockRestore()
    Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true })
  })

  it('stops the Windows OCR child on SIGTERM and is idempotent if disconnect follows', async () => {
    await import('../../ocr-frame-host')
    const onTerm = handlers.get('SIGTERM')
    const onDisconnect = handlers.get('disconnect')
    expect(onTerm).toBeTypeOf('function')
    expect(onDisconnect).toBeTypeOf('function')
    onTerm?.()
    onDisconnect?.()
    expect(h.stop).toHaveBeenCalledTimes(1)
  })

  it('stops the Windows OCR child when the utility process disconnects', async () => {
    await import('../../ocr-frame-host')
    const onDisconnect = handlers.get('disconnect')
    expect(onDisconnect).toBeTypeOf('function')
    onDisconnect?.()
    expect(h.stop).toHaveBeenCalledTimes(1)
  })
})
