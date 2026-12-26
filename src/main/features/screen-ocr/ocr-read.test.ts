import { describe, expect, it } from 'vitest'
import {
  createOcrRead,
  reportServedEngine,
  type OcrNativeModule,
  type OcrNativeResult,
  type OcrReadResult
} from './ocr-read'

const LINE = { text: 'Hello', x: 1, y: 2, w: 3, h: 4, confidence: 0.95 }

function result(over: Partial<OcrNativeResult> = {}): OcrNativeResult {
  return {
    ok: true,
    code: '',
    width: 20,
    height: 10,
    lines: [LINE],
    cache: 'full',
    engine: 'vision',
    ...over
  }
}

function pixels() {
  return { data: Buffer.alloc(16, 1), width: 2, height: 2 }
}

function system(text = 'Kept'): OcrReadResult {
  return {
    width: 4,
    height: 4,
    lines: [{ text, x: 0, y: 0, w: 1, h: 1, confidence: 1 }],
    engine: 'system',
    cache: 'fallback'
  }
}

describe('ocrRead', () => {
  it('returns rust lines for an accurate read and records that the module loaded', async () => {
    const seen: string[] = []
    const reader = createOcrRead({
      enabled: true,
      loadNative: () =>
        ({
          ocrRead: (_buf: Buffer, _w: number, _h: number, mode: string) => {
            seen.push(mode)
            return result()
          }
        }) as unknown as OcrNativeModule,
      decode: () => pixels(),
      fallback: async () => {
        throw new Error('fallback should not run')
      }
    })
    expect(reader.status()).toEqual({ engine: 'unset', reason: 'unloaded' })
    const reading = await reader.ocrRead('aW1hZ2U=', 'accurate')
    expect(seen).toEqual(['accurate'])
    expect(reading?.engine).toBe('rust')
    expect(reading?.cache).toBe('full')
    expect(reading?.lines).toEqual([{ text: 'Hello', x: 1, y: 2, w: 3, h: 4, confidence: 0.95 }])
    expect(reader.status()).toEqual({ engine: 'rust', reason: 'rust' })
  })

  it('passes fast through and keeps a cache hit on the result', async () => {
    const reader = createOcrRead({
      enabled: true,
      loadNative: () =>
        ({
          ocrRead: (_buf: Buffer, _w: number, _h: number, mode: string) =>
            result({ cache: mode === 'fast' ? 'hit' : 'full' })
        }) as unknown as OcrNativeModule,
      decode: () => pixels(),
      fallback: async () => {
        throw new Error('fallback should not run')
      }
    })
    const reading = await reader.ocrRead('aW1hZ2U=', 'fast')
    expect(reading?.cache).toBe('hit')
    expect(reading?.engine).toBe('rust')
  })

  it('uses the system engine when the module fails to load', async () => {
    let nativeCalls = 0
    const reader = createOcrRead({
      enabled: true,
      loadNative: () => {
        nativeCalls += 1
        return null
      },
      decode: () => pixels(),
      fallback: async () => system()
    })
    const first = await reader.ocrRead('aW1hZ2U=', 'fast')
    const second = await reader.ocrRead('aW1hZ2U=', 'accurate')
    expect(first?.engine).toBe('system')
    expect(first?.lines[0]?.text).toBe('Kept')
    expect(second?.lines[0]?.text).toBe('Kept')
    expect(nativeCalls).toBe(1)
    expect(reader.status()).toEqual({ engine: 'system', reason: 'load' })
  })

  it('does not load the module when the rust reader is switched off', async () => {
    let loaded = 0
    const reader = createOcrRead({
      enabled: false,
      loadNative: () => {
        loaded += 1
        return { ocrRead: () => result() } as unknown as OcrNativeModule
      },
      decode: () => pixels(),
      fallback: async (_image, mode) => system(mode)
    })
    const reading = await reader.ocrRead('aW1hZ2U=', 'accurate')
    expect(loaded).toBe(0)
    expect(reading?.lines[0]?.text).toBe('accurate')
    expect(reader.status()).toEqual({ engine: 'system', reason: 'gate' })
  })

  it('falls back for a vision failure and still reports the module as loaded', async () => {
    const reader = createOcrRead({
      enabled: true,
      loadNative: () =>
        ({
          ocrRead: () => result({ ok: false, code: 'vision-failed', lines: [], width: 0, height: 0 })
        }) as unknown as OcrNativeModule,
      decode: () => pixels(),
      fallback: async () => system('Back')
    })
    const reading = await reader.ocrRead('aW1hZ2U=', 'fast')
    expect(reading?.engine).toBe('system')
    expect(reading?.lines[0]?.text).toBe('Back')
    expect(reader.status()).toEqual({ engine: 'rust', reason: 'rust' })
  })

  it('falls back when the native call throws and does not put the error text on the result', async () => {
    const reader = createOcrRead({
      enabled: true,
      loadNative: () =>
        ({
          ocrRead: () => {
            throw new Error('secret screen phrase')
          }
        }) as unknown as OcrNativeModule,
      decode: () => pixels(),
      fallback: async () => system('Safe')
    })
    const reading = await reader.ocrRead('aW1hZ2U=', 'fast')
    expect(reading?.lines[0]?.text).toBe('Safe')
    expect(JSON.stringify(reader.status())).not.toContain('secret')
    expect(JSON.stringify(reading)).not.toContain('secret')
  })

  it('returns null for an empty, blank, or undecodable image and calls neither engine', async () => {
    let calls = 0
    const reader = createOcrRead({
      enabled: true,
      loadNative: () =>
        ({
          ocrRead: () => {
            calls += 1
            return result()
          }
        }) as unknown as OcrNativeModule,
      decode: (image) => (image === 'aW1hZ2U=' ? pixels() : null),
      fallback: async () => {
        calls += 1
        return system()
      }
    })
    expect(await reader.ocrRead('', 'fast')).toBeNull()
    expect(await reader.ocrRead('   ', 'accurate')).toBeNull()
    expect(await reader.ocrRead('%%%', 'fast')).toBeNull()
    expect(calls).toBe(0)
  })

  it('returns null when the decoded buffer is shorter than the claimed size', async () => {
    let calls = 0
    const reader = createOcrRead({
      enabled: true,
      loadNative: () =>
        ({
          ocrRead: () => {
            calls += 1
            return result()
          }
        }) as unknown as OcrNativeModule,
      decode: () => ({ data: Buffer.alloc(4), width: 8, height: 8 }),
      fallback: async () => {
        calls += 1
        return system()
      }
    })
    expect(await reader.ocrRead('aW1hZ2U=', 'fast')).toBeNull()
    expect(calls).toBe(0)
  })

  it('drops blank lines and lines under the confidence floor', async () => {
    const reader = createOcrRead({
      enabled: true,
      loadNative: () =>
        ({
          ocrRead: () =>
            result({
              lines: [
                { text: '  Keep  ', x: 0, y: 0, w: 2, h: 2, confidence: 0.3 },
                { text: 'nope', x: 0, y: 3, w: 2, h: 2, confidence: 0.29 },
                { text: '   ', x: 0, y: 6, w: 1, h: 1, confidence: 1 }
              ]
            })
        }) as unknown as OcrNativeModule,
      decode: () => pixels(),
      fallback: async () => system()
    })
    const reading = await reader.ocrRead('aW1hZ2U=', 'fast')
    expect(reading?.lines.map((line) => line.text)).toEqual(['Keep'])
  })

  it('treats an unknown cache label as a full read', async () => {
    const reader = createOcrRead({
      enabled: true,
      loadNative: () => ({ ocrRead: () => result({ cache: 'nope' }) }) as unknown as OcrNativeModule,
      decode: () => pixels(),
      fallback: async () => system()
    })
    expect((await reader.ocrRead('aW1hZ2U=', 'fast'))?.cache).toBe('full')
  })

  it('runs one read at a time', async () => {
    let inFlight = 0
    let max = 0
    const reader = createOcrRead({
      enabled: true,
      loadNative: () =>
        ({
          ocrRead: async () => {
            inFlight += 1
            max = Math.max(max, inFlight)
            await new Promise((resolve) => setTimeout(resolve, 30))
            inFlight -= 1
            return result()
          }
        }) as unknown as OcrNativeModule,
      decode: () => pixels(),
      fallback: async () => null
    })
    const both = await Promise.all([reader.ocrRead('a', 'fast'), reader.ocrRead('b', 'accurate')])
    expect(max).toBe(1)
    expect(both.map((reading) => reading?.engine)).toEqual(['rust', 'rust'])
  })

  it('returns null when the fallback rejects', async () => {
    const reader = createOcrRead({
      enabled: false,
      loadNative: () => null,
      decode: () => pixels(),
      fallback: async () => {
        throw new Error('helper down')
      }
    })
    expect(await reader.ocrRead('aW1hZ2U=', 'fast')).toBeNull()
    expect(reader.status().reason).toBe('gate')
  })

  it('probe records a missing addon as the system engine before any image is read', () => {
    let nativeCalls = 0
    let fallbackCalls = 0
    const reader = createOcrRead({
      enabled: true,
      loadNative: () => {
        nativeCalls += 1
        return null
      },
      decode: () => pixels(),
      fallback: async () => {
        fallbackCalls += 1
        return system()
      }
    })
    expect(reader.probe()).toEqual({ engine: 'system', reason: 'load' })
    expect(reader.status()).toEqual({ engine: 'system', reason: 'load' })
    expect(nativeCalls).toBe(1)
    expect(fallbackCalls).toBe(0)
    expect(reader.probe()).toEqual({ engine: 'system', reason: 'load' })
    expect(nativeCalls).toBe(1)
  })

  it('probe records rust when the addon loads and does not read an image', () => {
    let reads = 0
    const reader = createOcrRead({
      enabled: true,
      loadNative: () =>
        ({
          ocrRead: () => {
            reads += 1
            return result()
          }
        }) as unknown as OcrNativeModule,
      decode: () => {
        throw new Error('decode should not run')
      },
      fallback: async () => {
        throw new Error('fallback should not run')
      }
    })
    expect(reader.probe()).toEqual({ engine: 'rust', reason: 'rust' })
    expect(reads).toBe(0)
  })

  it('probe records the gate without loading the addon', () => {
    let loaded = 0
    const reader = createOcrRead({
      enabled: false,
      loadNative: () => {
        loaded += 1
        return { ocrRead: () => result() } as unknown as OcrNativeModule
      },
      decode: () => pixels(),
      fallback: async () => system()
    })
    expect(reader.probe()).toEqual({ engine: 'system', reason: 'gate' })
    expect(loaded).toBe(0)
  })

  it('probe turns a throwing loader into the system engine and keeps the error off the status', () => {
    const reader = createOcrRead({
      enabled: true,
      loadNative: () => {
        throw new Error('secret screen phrase')
      },
      decode: () => pixels(),
      fallback: async () => system()
    })
    expect(reader.probe()).toEqual({ engine: 'system', reason: 'load' })
    expect(JSON.stringify(reader.status())).not.toContain('secret')
  })

  it('reports the system engine when rust was loaded but the fallback served the read', async () => {
    const reader = createOcrRead({
      enabled: true,
      loadNative: () =>
        ({
          ocrRead: () => result({ ok: false, code: 'vision-failed', lines: [], width: 0, height: 0 })
        }) as unknown as OcrNativeModule,
      decode: () => pixels(),
      fallback: async () => system('Back')
    })
    const reading = await reader.ocrRead('aW1hZ2U=', 'fast')
    expect(reading?.engine).toBe('system')
    expect(reader.status()).toEqual({ engine: 'rust', reason: 'rust' })
    expect(reportServedEngine(reading, reader.status())).toEqual({ engine: 'system', reason: 'fallback' })
  })

  it('reports fallback when the native call throws and the system engine returns text', async () => {
    const reader = createOcrRead({
      enabled: true,
      loadNative: () =>
        ({
          ocrRead: () => {
            throw new Error('secret screen phrase')
          }
        }) as unknown as OcrNativeModule,
      decode: () => pixels(),
      fallback: async () => system('Safe')
    })
    const reading = await reader.ocrRead('aW1hZ2U=', 'fast')
    expect(reportServedEngine(reading, reader.status())).toEqual({ engine: 'system', reason: 'fallback' })
    expect(JSON.stringify(reportServedEngine(reading, reader.status()))).not.toContain('secret')
  })

  it('keeps the gate and load reasons when rust never served the read', async () => {
    const gated = createOcrRead({
      enabled: false,
      loadNative: () => null,
      decode: () => pixels(),
      fallback: async () => system('Gated')
    })
    const gatedReading = await gated.ocrRead('aW1hZ2U=', 'fast')
    expect(reportServedEngine(gatedReading, gated.status())).toEqual({ engine: 'system', reason: 'gate' })

    const missing = createOcrRead({
      enabled: true,
      loadNative: () => null,
      decode: () => pixels(),
      fallback: async () => system('Missing')
    })
    const missingReading = await missing.ocrRead('aW1hZ2U=', 'fast')
    expect(reportServedEngine(missingReading, missing.status())).toEqual({ engine: 'system', reason: 'load' })
  })

  it('reports rust only when that read produced the text, and leaves a null read on the loaded module', () => {
    expect(
      reportServedEngine(
        { width: 2, height: 2, lines: [], engine: 'rust', cache: 'full' },
        { engine: 'rust', reason: 'rust' }
      )
    ).toEqual({ engine: 'rust', reason: 'rust' })
    expect(reportServedEngine(null, { engine: 'rust', reason: 'rust' })).toEqual({
      engine: 'rust',
      reason: 'rust'
    })
    expect(reportServedEngine(null, { engine: 'unset', reason: 'unloaded' })).toEqual({
      engine: 'unset',
      reason: 'unloaded'
    })
  })
})
