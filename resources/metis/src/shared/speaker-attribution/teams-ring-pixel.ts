/**
 * Pure on-device pixel detector for Microsoft Teams active-speaker highlights:
 * video-tile speaking rings and right-pane participant speaker/avatar indicators.
 * No AI/VLM model touches pixels and no image or pixel buffer ever leaves this process.
 */
import { acceptSpeakerName, foldSpeakerName } from './names'

export const TEAMS_RING_OCR_KILL_SWITCH = 'METIS_TEAMS_RING_OCR_OFF'

export interface PixelFrame {
  data: Uint8Array
  width: number
  height: number
  format: 'bgra' | 'rgba'
}

export interface OcrTextLine {
  text: string
  x: number
  y: number
  w: number
  h: number
}

export type ActiveSpeakerKind = 'tile-ring' | 'participant-icon'

export interface ActiveSpeakerHit {
  name: string
  kind: ActiveSpeakerKind
}

export interface TeamsActiveSpeakersResult {
  active: ActiveSpeakerHit[]
  overlap: boolean
}

type SafeFrame = { data: Uint8Array; width: number; height: number; bgra: boolean }
type Rect = readonly [number, number, number, number]

const TILE_RUN_MIN = 18
const CORNER_CONNECTED_MIN = 36
const ICON_CLUSTER_MIN = 10
const MUTED_RED_REJECT_MIN = 4

/** Matches Teams purple/indigo speaking accents (hue 215-268 deg, sat >= 0.30, val >= 0.35, b > r, b > g). */
export function isTeamsSpeakingAccent(r: number, g: number, b: number): boolean {
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return false
  const cr = Math.max(0, Math.min(255, r))
  const cg = Math.max(0, Math.min(255, g))
  const cb = Math.max(0, Math.min(255, b))
  if (cb <= cr || cb <= cg || cb / 255 < 0.35) return false
  const delta = cb - Math.min(cr, cg)
  if (delta / cb < 0.3) return false
  const hue = 60 * ((cr - cg) / delta + 4)
  return hue >= 215 && hue <= 268
}

function toSafeFrame(frame: PixelFrame | null | undefined): SafeFrame | null {
  if (!frame || !(frame.data instanceof Uint8Array)) return null
  if (frame.format !== 'bgra' && frame.format !== 'rgba') return null
  if (!Number.isFinite(frame.width) || !Number.isFinite(frame.height)) return null
  const width = Math.floor(frame.width)
  const height = Math.floor(frame.height)
  if (width < 1 || height < 1 || frame.data.length < 4) return null
  const effHeight = Math.min(height, Math.floor(frame.data.length / (width * 4)))
  return effHeight >= 1 ? { data: frame.data, width, height: effHeight, bgra: frame.format === 'bgra' } : null
}

function readRgb(sf: SafeFrame, x: number, y: number): [number, number, number] | null {
  if (x < 0 || x >= sf.width || y < 0 || y >= sf.height) return null
  const idx = (y * sf.width + x) * 4
  if (!Number.isSafeInteger(idx) || idx < 0 || idx + 3 >= sf.data.length) return null
  return sf.bgra
    ? [sf.data[idx + 2], sf.data[idx + 1], sf.data[idx]]
    : [sf.data[idx], sf.data[idx + 1], sf.data[idx + 2]]
}

function isAccentAt(sf: SafeFrame, x: number, y: number): boolean {
  const rgb = readRgb(sf, x, y)
  return rgb !== null && isTeamsSpeakingAccent(rgb[0], rgb[1], rgb[2])
}

function clampRect(sf: SafeFrame, x0: number, x1: number, y0: number, y1: number): Rect | null {
  const cx0 = Math.max(0, Math.min(sf.width - 1, Math.floor(x0)))
  const cx1 = Math.max(-1, Math.min(sf.width - 1, Math.floor(x1)))
  const cy0 = Math.max(0, Math.min(sf.height - 1, Math.floor(y0)))
  const cy1 = Math.max(-1, Math.min(sf.height - 1, Math.floor(y1)))
  return cx0 <= cx1 && cy0 <= cy1 ? [cx0, cx1, cy0, cy1] : null
}

function maxAxisRun(sf: SafeFrame, rect: Rect | null, horizontal: boolean): number {
  if (!rect) return 0
  let best = 0
  const [x0, x1, y0, y1] = rect
  const outer0 = horizontal ? y0 : x0
  const outer1 = horizontal ? y1 : x1
  const inner0 = horizontal ? x0 : y0
  const inner1 = horizontal ? x1 : y1
  for (let outer = outer0; outer <= outer1; outer += 1) {
    let run = 0
    for (let inner = inner0; inner <= inner1; inner += 1) {
      const hit = horizontal ? isAccentAt(sf, inner, outer) : isAccentAt(sf, outer, inner)
      run = hit ? run + 1 : 0
      if (run > best) best = run
    }
  }
  return best
}

function hasCornerConnectedArc(sf: SafeFrame, x: number, y: number, h: number): boolean {
  const leftEdge = Math.floor(x - 2)
  const bottomEdge = Math.floor(y + h + 2)
  const box = clampRect(sf, x - 24, x + 36, y - 24, y + h + 24)
  if (!box) return false
  const [bx0, bx1, by0, by1] = box
  const spanW = bx1 - bx0 + 1
  const spanH = by1 - by0 + 1
  const pts = new Set<number>()
  for (let py = by0; py <= by1; py += 1) {
    for (let px = bx0; px <= bx1; px += 1) {
      if ((px <= leftEdge || py >= bottomEdge) && isAccentAt(sf, px, py)) {
        pts.add((py - by0) * spanW + (px - bx0))
      }
    }
  }
  if (pts.size < CORNER_CONNECTED_MIN) return false
  const visited = new Set<number>()
  for (const start of pts) {
    if (visited.has(start)) continue
    const queue = [start]
    visited.add(start)
    let count = 0
    let touchesLeft = false
    let touchesBottom = false
    while (queue.length > 0) {
      const cur = queue.pop()!
      count += 1
      const rx = cur % spanW
      const ry = Math.floor(cur / spanW)
      if (bx0 + rx <= leftEdge) touchesLeft = true
      if (by0 + ry >= bottomEdge) touchesBottom = true
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = rx + dx
          const ny = ry + dy
          const key = ny * spanW + nx
          if (nx >= 0 && nx < spanW && ny >= 0 && ny < spanH && pts.has(key) && !visited.has(key)) {
            visited.add(key)
            queue.push(key)
          }
        }
      }
    }
    if (count >= CORNER_CONNECTED_MIN && touchesLeft && touchesBottom) return true
  }
  return false
}

function hasTileSpeakingRing(sf: SafeFrame, fullHeight: number, line: OcrTextLine): boolean {
  const w = Math.min(line.w, 480)
  const h = Math.min(line.h, 160)
  if (line.y < fullHeight * 0.06 || line.y + h > fullHeight * 0.94) return false
  const bottom = clampRect(sf, line.x - 24, line.x + Math.max(w, 24) + 12, line.y + h + 2, line.y + h + 24)
  const left = clampRect(sf, line.x - 24, line.x - 2, line.y - Math.max(h, 24), line.y + h + 24)
  if (maxAxisRun(sf, bottom, true) >= TILE_RUN_MIN && maxAxisRun(sf, left, false) >= TILE_RUN_MIN) return true
  return hasCornerConnectedArc(sf, line.x, line.y, h)
}

function scanIconWindow(sf: SafeFrame, rect: Rect | null): { accent: number; red: number; spanH: number } {
  if (!rect) return { accent: 0, red: 0, spanH: 0 }
  const [x0, x1, y0, y1] = rect
  let accent = 0
  let red = 0
  let minY = y1 + 1
  let maxY = y0 - 1
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const rgb = readRgb(sf, x, y)
      if (!rgb) continue
      if (rgb[0] > 170 && rgb[1] < 90 && rgb[2] < 90) red += 1
      else if (isTeamsSpeakingAccent(rgb[0], rgb[1], rgb[2])) {
        accent += 1
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  return { accent, red, spanH: accent > 0 ? maxY - minY + 1 : 0 }
}

function hasParticipantIcon(sf: SafeFrame, fullWidth: number, fullHeight: number, line: OcrTextLine): boolean {
  const w = Math.min(line.w, 480)
  const h = Math.min(line.h, 120)
  if (line.x < fullWidth * 0.62 || line.y < fullHeight * 0.06 || line.y + h > fullHeight * 0.88) return false
  const left = scanIconWindow(sf, clampRect(sf, line.x - 44, line.x - 4, line.y - 6, line.y + h + 6))
  const right = scanIconWindow(sf, clampRect(sf, line.x + w + 4, line.x + w + 48, line.y - 6, line.y + h + 6))
  if (left.red + right.red >= MUTED_RED_REJECT_MIN) return false
  const maxSpan = h * 2.2
  return (
    (left.accent >= ICON_CLUSTER_MIN && left.spanH <= maxSpan) ||
    (right.accent >= ICON_CLUSTER_MIN && right.spanH <= maxSpan)
  )
}

export function detectTeamsActiveSpeakers(
  frame: PixelFrame,
  lines: readonly OcrTextLine[],
  roster: readonly string[] = []
): TeamsActiveSpeakersResult {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  if (env?.[TEAMS_RING_OCR_KILL_SWITCH] === '1') return { active: [], overlap: false }
  const sf = toSafeFrame(frame)
  if (!sf || !Array.isArray(lines) || lines.length === 0) return { active: [], overlap: false }
  const fullWidth = Math.floor(frame.width)
  const fullHeight = Math.floor(frame.height)
  const safeRoster = Array.isArray(roster) ? roster.filter((item): item is string => typeof item === 'string') : []
  const seen = new Set<string>()
  const active: ActiveSpeakerHit[] = []
  for (const line of lines) {
    if (!line || typeof line.text !== 'string' || line.text.includes(':')) continue
    if (!Number.isFinite(line.x) || !Number.isFinite(line.y) || !Number.isFinite(line.w) || !Number.isFinite(line.h)) {
      continue
    }
    if (line.w <= 0 || line.h <= 0) continue
    const name = acceptSpeakerName(line.text, safeRoster, false)
    if (!name) continue
    const key = foldSpeakerName(name)
    if (seen.has(key)) continue
    if (hasTileSpeakingRing(sf, fullHeight, line)) {
      seen.add(key)
      active.push({ name, kind: 'tile-ring' })
    } else if (hasParticipantIcon(sf, fullWidth, fullHeight, line)) {
      seen.add(key)
      active.push({ name, kind: 'participant-icon' })
    }
  }
  return { active, overlap: active.length >= 2 }
}
