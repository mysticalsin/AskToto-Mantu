/**
 * One OCR read for the utility process. The Rust addon is the reader when it loads.
 * A load failure, or a switched-off reader, uses the injected system engine.
 * Image bytes and recognized text stay in this process.
 */
export const OCR_MIN_CONFIDENCE = 0.3

/** The reader is on only while the accuracy and speed gates hold. The gate test locks this flag. */
export const RUST_READER_ENABLED = true

export type OcrMode = 'fast' | 'accurate'
export type OcrCache = 'hit' | 'tiles' | 'full' | 'fallback'

export interface OcrLine {
  text: string
  x: number
  y: number
  w: number
  h: number
  confidence: number
}

export interface OcrPixels {
  data: Buffer
  width: number
  height: number
}

export interface OcrReadResult {
  width: number
  height: number
  lines: OcrLine[]
  engine: 'rust' | 'system'
  cache: OcrCache
}

export interface OcrNativeResult {
  ok: boolean
  code: string
  width: number
  height: number
  lines: OcrLine[]
  cache: string
  engine: string
}

export interface TilePlan {
  kind: string
  tiles: number[]
  x: number
  y: number
  w: number
  h: number
}

export interface OcrNativeModule {
  ocrRead(
    pixels: Buffer,
    width: number,
    height: number,
    mode: string
  ): OcrNativeResult | Promise<OcrNativeResult>
  tileHashes(pixels: Buffer, width: number, height: number): string[]
  diffTileHashes(previous: string[], next: string[]): number[]
  planTiles(previous: string[], next: string[], width: number, height: number): TilePlan
  rememberTile(key: string, text: string): void
  recallTile(key: string): string | null
  resetTileCache(): void
  bufferBytes(): number
  engineKind(): string
}

export interface OcrEngineStatus {
  engine: 'rust' | 'system' | 'unset'
  reason: 'rust' | 'load' | 'gate' | 'unloaded'
}

export interface OcrReadDeps {
  enabled: boolean
  loadNative: () => OcrNativeModule | null
  decode: (image: string) => OcrPixels | null
  fallback: (image: string, mode: OcrMode) => Promise<OcrReadResult | null>
}

export interface OcrReader {
  ocrRead(image: string, mode: OcrMode): Promise<OcrReadResult | null>
  status(): OcrEngineStatus
}

function cacheOf(value: string): OcrCache {
  if (value === 'hit' || value === 'tiles' || value === 'full' || value === 'fallback') return value
  return 'full'
}

function usable(lines: readonly OcrLine[]): OcrLine[] {
  const kept: OcrLine[] = []
  for (const line of lines) {
    if (line.confidence < OCR_MIN_CONFIDENCE) continue
    const text = line.text.trim()
    if (!text) continue
    kept.push({ ...line, text })
  }
  return kept
}

function pixelsOk(pixels: OcrPixels | null): pixels is OcrPixels {
  if (!pixels || pixels.width < 1 || pixels.height < 1) return false
  return pixels.data.length >= pixels.width * pixels.height * 4
}

export function createOcrRead(deps: OcrReadDeps): OcrReader {
  let status: OcrEngineStatus = { engine: 'unset', reason: 'unloaded' }
  let native: OcrNativeModule | null | undefined
  let chain: Promise<void> = Promise.resolve()

  const ensure = (): OcrNativeModule | null => {
    if (native !== undefined) return native
    try {
      native = deps.loadNative()
    } catch {
      native = null
    }
    return native
  }

  const fallback = async (image: string, mode: OcrMode): Promise<OcrReadResult | null> => {
    try {
      return await deps.fallback(image, mode)
    } catch {
      return null
    }
  }

  const readOnce = async (image: string, mode: OcrMode): Promise<OcrReadResult | null> => {
    if (!image.trim()) return null
    if (!deps.enabled) {
      status = { engine: 'system', reason: 'gate' }
      return fallback(image, mode)
    }
    const loaded = ensure()
    if (!loaded) {
      status = { engine: 'system', reason: 'load' }
      return fallback(image, mode)
    }
    status = { engine: 'rust', reason: 'rust' }
    const pixels = deps.decode(image)
    if (!pixelsOk(pixels)) return null
    try {
      const raw = await loaded.ocrRead(pixels.data, pixels.width, pixels.height, mode)
      if (!raw?.ok) return fallback(image, mode)
      return {
        width: raw.width,
        height: raw.height,
        lines: usable(raw.lines ?? []),
        engine: 'rust',
        cache: cacheOf(raw.cache)
      }
    } catch {
      return fallback(image, mode)
    }
  }

  return {
    ocrRead(image, mode) {
      const run = chain.then(() => readOnce(image, mode))
      chain = run.then(
        () => undefined,
        () => undefined
      )
      return run
    },
    status: () => status
  }
}
