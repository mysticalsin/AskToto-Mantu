/** Cheap change detection: a 32×32 luma print, then per-tile hashes. OCR runs only when a tile changed. */

export interface TilePrint {
  bits: bigint
  level: number
}

export interface FramePrint {
  tiles: TilePrint[]
}

export interface ChangedRegion {
  x: number
  y: number
  w: number
  h: number
}

const GRID = 32
const TILES_ACROSS = 4
const TILE = GRID / TILES_ACROSS
/** A one-pixel caret blink stays under this. A real edit does not. */
const HAMMING_CHANGE = 5
/** Mean brightness steps. A uniform tile that goes dark counts even when its bits stay flat. */
const LEVEL_CHANGE = 2
/** More changed tiles than this, and one full-frame read is cheaper than a crop. */
const FULL_FRAME_TILES = 8

/** Fast 32-bit FNV-1a over a string. A false "same" only skips a re-read. */
export function fnv1a(str: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

function luma(data: Uint8Array, width: number, height: number, x: number, y: number): number {
  const sx = Math.min(width - 1, Math.floor(((x + 0.5) * width) / GRID))
  const sy = Math.min(height - 1, Math.floor(((y + 0.5) * height) / GRID))
  const i = (sy * width + sx) * 4
  return ((data[i] ?? 0) + (data[i + 1] ?? 0) + (data[i + 2] ?? 0)) / 3
}

/** 16 tiles. Each tile is a mean-threshold hash plus a brightness level. */
export function fingerprintBitmap(data: Uint8Array, width: number, height: number): FramePrint {
  if (width < 1 || height < 1 || data.length < 4) return { tiles: [] }
  const tiles: TilePrint[] = []
  for (let ty = 0; ty < TILES_ACROSS; ty++) {
    for (let tx = 0; tx < TILES_ACROSS; tx++) {
      const samples: number[] = []
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) samples.push(luma(data, width, height, tx * TILE + x, ty * TILE + y))
      }
      const mean = samples.reduce((sum, n) => sum + n, 0) / samples.length
      let bits = 0n
      for (let i = 0; i < samples.length; i++) {
        if (samples[i]! >= mean) bits |= 1n << BigInt(i)
      }
      tiles.push({ bits, level: Math.round(mean / 4) })
    }
  }
  return { tiles }
}

function hamming(a: bigint, b: bigint): number {
  let x = a ^ b
  let n = 0
  while (x) {
    n += Number(x & 1n)
    x >>= 1n
  }
  return n
}

export function tilesChanged(before: FramePrint, after: FramePrint): number[] {
  const changed: number[] = []
  const count = Math.min(before.tiles.length, after.tiles.length)
  for (let i = 0; i < count; i++) {
    const left = before.tiles[i]
    const right = after.tiles[i]
    if (!left || !right) continue
    const level = Math.abs(left.level - right.level)
    if (hamming(left.bits, right.bits) >= HAMMING_CHANGE || level >= LEVEL_CHANGE) changed.push(i)
  }
  return changed
}

/** The union of the changed tiles, or the whole frame when most of it moved. Null when nothing changed. */
export function changedRegion(tiles: readonly number[]): ChangedRegion | null {
  if (tiles.length === 0) return null
  if (tiles.length > FULL_FRAME_TILES) return { x: 0, y: 0, w: 1, h: 1 }
  let minX = TILES_ACROSS
  let minY = TILES_ACROSS
  let maxX = 0
  let maxY = 0
  for (const index of tiles) {
    const tx = index % TILES_ACROSS
    const ty = Math.floor(index / TILES_ACROSS)
    minX = Math.min(minX, tx)
    minY = Math.min(minY, ty)
    maxX = Math.max(maxX, tx)
    maxY = Math.max(maxY, ty)
  }
  return {
    x: minX / TILES_ACROSS,
    y: minY / TILES_ACROSS,
    w: (maxX - minX + 1) / TILES_ACROSS,
    h: (maxY - minY + 1) / TILES_ACROSS
  }
}
