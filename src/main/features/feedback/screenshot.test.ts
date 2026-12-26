import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const images = vi.hoisted(() => ({ current: null as FakeImage | null }))

interface FakeImage {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  resize(opts: { width: number; height: number }): FakeImage
  toJPEG(quality: number): Buffer
  toPNG(): Buffer
}

vi.mock('electron', () => ({
  nativeImage: {
    createFromBuffer: () => images.current
  }
}))

import { FEEDBACK_SCREENSHOT_MAX_BYTES } from '@shared/feedback-contract'
import { captureOverlay } from './screenshot'

function image(width: number, height: number, jpegAt: (quality: number) => number): FakeImage {
  const self: FakeImage = {
    isEmpty: () => width <= 0 || height <= 0,
    getSize: () => ({ width, height }),
    resize: (opts) => image(opts.width, opts.height, jpegAt),
    toJPEG: (quality) => Buffer.alloc(jpegAt(quality)),
    toPNG: () => Buffer.from('png')
  }
  return self
}

beforeEach(() => {
  images.current = null
})

describe('overlay screenshot', () => {
  it('uses only the passed window and fits the long side and the byte cap', async () => {
    images.current = image(3200, 1800, (quality) => (quality >= 80 ? 1_000_000 : 400_000))
    const other = { webContents: { capturePage: vi.fn() } }
    const win = {
      webContents: { capturePage: vi.fn(async () => ({ toPNG: () => Buffer.from('png') })) }
    }
    const shot = await captureOverlay(win)
    expect(other.webContents.capturePage).not.toHaveBeenCalled()
    expect(win.webContents.capturePage).toHaveBeenCalledOnce()
    expect(shot).not.toBeNull()
    expect(Math.max(shot!.width, shot!.height)).toBeLessThanOrEqual(1600)
    expect(shot!.width).toBe(1600)
    expect(shot!.height).toBe(900)
    expect(shot!.jpeg.length).toBeLessThanOrEqual(FEEDBACK_SCREENSHOT_MAX_BYTES)
  })

  it('returns null when capture fails or the jpeg cannot fit', async () => {
    images.current = image(100, 100, () => FEEDBACK_SCREENSHOT_MAX_BYTES + 10)
    const win = { webContents: { capturePage: vi.fn(async () => ({ toPNG: () => Buffer.from('png') })) } }
    expect(await captureOverlay(win)).toBeNull()
    win.webContents.capturePage.mockRejectedValueOnce(new Error('capture failed'))
    images.current = image(100, 100, () => 20)
    expect(await captureOverlay(win)).toBeNull()
    expect(await captureOverlay({ isDestroyed: () => true, webContents: { capturePage: vi.fn() } })).toBeNull()
  })

  it('does not mention desktopCapturer anywhere in the feature', () => {
    const dir = join(__dirname)
    const files = readdirSync(dir).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    expect(files.length).toBeGreaterThan(0)
    for (const name of files) {
      const text = ts.sys.readFile(join(dir, name)) ?? ''
      expect(text).not.toMatch(/desktopCapturer/)
    }
  })
})
