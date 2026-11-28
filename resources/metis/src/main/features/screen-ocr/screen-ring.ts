/** In-memory text of recent screen reads. No pixels. Capped so a long session cannot grow it. */
import type { FramePrint } from './frame-fingerprint'

export const RING_LIMIT = 20
export const RING_BYTE_LIMIT = 256 * 1024

export interface ScreenSnap {
  text: string
  capturedAt: number
  confirmedAt: number
  hash: number
  windowId: string
  /** Luma print of the frame this text came from. Absent prints are never served to an ask. */
  print?: FramePrint
}

export interface ScreenRing {
  push(snap: ScreenSnap): void
  latest(): ScreenSnap | null
  recent(): ScreenSnap[]
  touch(confirmedAt: number): void
  clear(): void
  bytes(): number
}

function clip(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text
  let end = text.length
  while (end > 0 && Buffer.byteLength(text.slice(0, end)) > max) end -= 1
  return text.slice(0, end)
}

function copyPrint(value: unknown): FramePrint | undefined {
  if (!value || typeof value !== 'object') return undefined
  const tiles = (value as { tiles?: unknown }).tiles
  if (!Array.isArray(tiles) || tiles.length === 0) return undefined
  const copied: FramePrint['tiles'] = []
  for (const tile of tiles) {
    if (!tile || typeof tile !== 'object') return undefined
    const bits = (tile as { bits?: unknown }).bits
    const level = (tile as { level?: unknown }).level
    if (typeof bits !== 'bigint' || typeof level !== 'number' || !Number.isFinite(level)) return undefined
    copied.push({ bits, level })
  }
  return { tiles: copied }
}

function keep(raw: ScreenSnap): ScreenSnap {
  const print = copyPrint(raw.print)
  return {
    text: typeof raw.text === 'string' ? raw.text : '',
    capturedAt: raw.capturedAt,
    confirmedAt: raw.confirmedAt,
    hash: raw.hash,
    windowId: typeof raw.windowId === 'string' ? raw.windowId : '',
    ...(print ? { print } : {})
  }
}

export function createScreenRing(): ScreenRing {
  const snaps: ScreenSnap[] = []
  const size = (): number => snaps.reduce((sum, snap) => sum + Buffer.byteLength(snap.text), 0)
  return {
    push(raw) {
      const snap = keep(raw)
      snap.text = clip(snap.text, RING_BYTE_LIMIT)
      snaps.push(snap)
      while (snaps.length > RING_LIMIT || (snaps.length > 1 && size() > RING_BYTE_LIMIT)) snaps.shift()
    },
    latest() {
      const snap = snaps[snaps.length - 1]
      return snap ? { ...snap } : null
    },
    recent() {
      return snaps.map((snap) => ({ ...snap }))
    },
    touch(confirmedAt) {
      const snap = snaps[snaps.length - 1]
      if (snap) snap.confirmedAt = confirmedAt
    },
    clear() {
      snaps.length = 0
    },
    bytes: size
  }
}

let active: ScreenRing | null = null

/** The reader and the ask path share one ring. Tests that build their own ring do not publish it. */
export function publishScreenRing(ring: ScreenRing | null): void {
  active = ring
}

export function activeScreenRing(): ScreenRing | null {
  return active
}
