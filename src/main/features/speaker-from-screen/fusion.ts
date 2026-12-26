/**
 * Accuracy additions for the existing tile scorer. One pipeline: these checks
 * only add or remove a score. They do not open a second speaking-name path.
 * The bitmap stays in this process.
 */
import { isReservedSpeakerName } from '@shared/speaker-names'
import { hasPlausibleTrailingPersonName, isPlausibleOcrPersonName } from '@shared/speaker-screen-names'
import { isTeamsSpeakingPixel } from './color'

export interface AccentFrame {
  data: Uint8Array
  width: number
  height: number
  order?: 'rgba' | 'bgra'
}

export interface AccentLine {
  text: string
  x: number
  y: number
  w: number
  h: number
}

const TILE_RUN_MIN = 18
const CORNER_CONNECTED_MIN = 36
const ICON_CLUSTER_MIN = 10
const MUTED_RED_MIN = 4

const CHROME = new Set([
  'mute',
  'unmute',
  'leave',
  'chat',
  'share',
  'share screen',
  'participants',
  'people',
  'reactions',
  'more',
  'more actions',
  'stop video',
  'start video',
  'video',
  'camera',
  'mic',
  'microphone',
  'captions',
  'caption',
  'show captions',
  'hide captions',
  'live captions',
  'transcript',
  'live transcript',
  'recording',
  'record',
  'zoom',
  'zoom meeting',
  'teams',
  'microsoft teams',
  'meet',
  'google meet',
  'hand',
  'raise hand',
  'lower hand',
  'security',
  'view',
  'gallery',
  'speaker',
  'speakers',
  'settings',
  'audio',
  'invite',
  'copy',
  'copy link',
  'link',
  'waiting room',
  'breakout',
  'apps',
  'whiteboard',
  'note',
  'notes',
  'you',
  'them',
  'unknown',
  'host',
  'guest',
  'presenter',
  'attendee',
  'attendees',
  'react',
  'background',
  'effects',
  'filters',
  'leave meeting',
  'end meeting',
  'reduced motion',
  'prefers reduced motion',
  'prefers-reduced-motion',
  'muet',
  'activer le micro',
  'désactiver le micro',
  'quitter',
  'quitter la réunion',
  'partager',
  "partager l'écran",
  'personnes',
  'réactions',
  'plus',
  'autres actions',
  'caméra',
  'micro',
  'sous-titres',
  'enregistrement',
  'lever la main',
  'baisser la main',
  'paramètres',
  'affichage',
  'galerie',
  'conversation',
  'inviter',
  'copier le lien',
  "salle d'attente",
  'intervenant',
  'organisateur',
  'présentateur',
  'invité'
])

type Rgb = readonly [number, number, number]
type Rect = readonly [number, number, number, number]
type IconScan = { accent: number; red: number; spanH: number }

/** Strip controls and collapse whitespace. Does not decide whether the text is a person. */
export function cleanScreenLabel(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function foldScreenLabel(name: string): string {
  return cleanScreenLabel(name).toLowerCase()
}

function digitCount(name: string): number {
  return (name.match(/\d/g) ?? []).length
}

/** A label safe to score. Chrome, captions, addresses, OCR icon noise, and the operator key are not people. */
export function acceptScreenLabel(raw: unknown): string | null {
  const name = cleanScreenLabel(raw)
  if (name.length < 2 || name.length > 80) return null
  if (name.includes(':') || name.includes('@')) return null
  if (!/\p{L}/u.test(name)) return null
  if (digitCount(name) >= 6) return null
  if (isReservedSpeakerName(name)) return null
  if (CHROME.has(foldScreenLabel(name))) return null
  // Allow clean 1-4 word names (including first-name-only tiles for roster matching) and noisy OCR
  // lines that still end in a clean person name (so Outlook/roster matching can recover the real name),
  // while rejecting pure OCR icon garbage like "# XYwp TSP Par of" before it ever enters tracking.
  if (!isPlausibleOcrPersonName(name, 1) && !hasPlausibleTrailingPersonName(name)) return null
  return name
}

function readRgb(frame: AccentFrame, x: number, y: number): Rgb | null {
  if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) return null
  const i = (y * frame.width + x) * 4
  if (!Number.isSafeInteger(i) || i < 0 || i + 3 >= frame.data.length) return null
  const alpha = frame.data[i + 3] ?? 0
  if (alpha < 128) return null
  if (frame.order === 'bgra') return [frame.data[i + 2] ?? 0, frame.data[i + 1] ?? 0, frame.data[i] ?? 0]
  return [frame.data[i] ?? 0, frame.data[i + 1] ?? 0, frame.data[i + 2] ?? 0]
}

function isAccent(frame: AccentFrame, x: number, y: number): boolean {
  const rgb = readRgb(frame, x, y)
  return rgb !== null && isTeamsSpeakingPixel(rgb[0], rgb[1], rgb[2])
}

function isMutedRed(rgb: Rgb): boolean {
  return rgb[0] > 170 && rgb[1] < 90 && rgb[2] < 90
}

function finiteLine(line: AccentLine): boolean {
  return (
    Number.isFinite(line.x) &&
    Number.isFinite(line.y) &&
    Number.isFinite(line.w) &&
    Number.isFinite(line.h) &&
    line.w > 0 &&
    line.h > 0
  )
}

function clampRect(frame: AccentFrame, x0: number, x1: number, y0: number, y1: number): Rect | null {
  const left = Math.max(0, Math.min(frame.width - 1, Math.floor(x0)))
  const right = Math.max(-1, Math.min(frame.width - 1, Math.floor(x1)))
  const top = Math.max(0, Math.min(frame.height - 1, Math.floor(y0)))
  const bottom = Math.max(-1, Math.min(frame.height - 1, Math.floor(y1)))
  return left <= right && top <= bottom ? [left, right, top, bottom] : null
}

function maxAxisRun(frame: AccentFrame, rect: Rect | null, horizontal: boolean): number {
  if (!rect) return 0
  let best = 0
  const [x0, x1, y0, y1] = rect
  const outer0 = horizontal ? y0 : x0
  const outer1 = horizontal ? y1 : x1
  const inner0 = horizontal ? x0 : y0
  const inner1 = horizontal ? x1 : y1
  for (let outer = outer0; outer <= outer1; outer++) {
    let run = 0
    for (let inner = inner0; inner <= inner1; inner++) {
      const hit = horizontal ? isAccent(frame, inner, outer) : isAccent(frame, outer, inner)
      run = hit ? run + 1 : 0
      if (run > best) best = run
    }
  }
  return best
}

function hasCornerArc(frame: AccentFrame, x: number, y: number, h: number): boolean {
  const leftEdge = Math.floor(x - 2)
  const bottomEdge = Math.floor(y + h + 2)
  const box = clampRect(frame, x - 24, x + 36, y - 24, y + h + 24)
  if (!box) return false
  const [x0, x1, y0, y1] = box
  const spanW = x1 - x0 + 1
  const spanH = y1 - y0 + 1
  const pts = new Set<number>()
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      if ((px <= leftEdge || py >= bottomEdge) && isAccent(frame, px, py)) pts.add((py - y0) * spanW + (px - x0))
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
      const cur = queue.pop()
      if (cur === undefined) break
      count += 1
      const rx = cur % spanW
      const ry = Math.floor(cur / spanW)
      if (x0 + rx <= leftEdge) touchesLeft = true
      if (y0 + ry >= bottomEdge) touchesBottom = true
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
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

/** True when purple runs or a connected corner sit on the name, the way a Teams ring does. */
export function labelRingOn(frame: AccentFrame, line: AccentLine): boolean {
  if (!finiteLine(line) || !(frame.width > 0 && frame.height > 0)) return false
  const w = Math.min(line.w, 480)
  const h = Math.min(line.h, 160)
  if (line.y < frame.height * 0.06 || line.y + h > frame.height * 0.94) return false
  const bottom = clampRect(frame, line.x - 24, line.x + Math.max(w, 24) + 12, line.y + h + 2, line.y + h + 24)
  const left = clampRect(frame, line.x - 24, line.x - 2, line.y - Math.max(h, 24), line.y + h + 24)
  if (maxAxisRun(frame, bottom, true) >= TILE_RUN_MIN && maxAxisRun(frame, left, false) >= TILE_RUN_MIN) return true
  return hasCornerArc(frame, line.x, line.y, h)
}

function scanIcon(frame: AccentFrame, rect: Rect | null): IconScan {
  if (!rect) return { accent: 0, red: 0, spanH: 0 }
  const [x0, x1, y0, y1] = rect
  let accent = 0
  let red = 0
  let minY = y1 + 1
  let maxY = y0 - 1
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const rgb = readRgb(frame, x, y)
      if (!rgb) continue
      if (isMutedRed(rgb)) red += 1
      else if (isTeamsSpeakingPixel(rgb[0], rgb[1], rgb[2])) {
        accent += 1
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  return { accent, red, spanH: accent > 0 ? maxY - minY + 1 : 0 }
}

function inParticipantPane(frame: AccentFrame, line: AccentLine, h: number): boolean {
  return line.x >= frame.width * 0.62 && line.y >= frame.height * 0.06 && line.y + h <= frame.height * 0.88
}

/**
 * Participant-pane icon. `muted` means a red mic is showing, so the purple mark is not speech.
 * Names outside the pane stay on the tile-icon path.
 */
export function paneSpeaking(frame: AccentFrame, line: AccentLine): 'off' | 'on' | 'muted' {
  if (!finiteLine(line) || !(frame.width > 0 && frame.height > 0)) return 'off'
  const w = Math.min(line.w, 480)
  const h = Math.min(line.h, 120)
  if (!inParticipantPane(frame, line, h)) return 'off'
  const left = scanIcon(frame, clampRect(frame, line.x - 44, line.x - 4, line.y - 6, line.y + h + 6))
  const right = scanIcon(frame, clampRect(frame, line.x + w + 4, line.x + w + 48, line.y - 6, line.y + h + 6))
  if (left.red + right.red >= MUTED_RED_MIN) return 'muted'
  const maxSpan = h * 2.2
  const speaking =
    (left.accent >= ICON_CLUSTER_MIN && left.spanH <= maxSpan) ||
    (right.accent >= ICON_CLUSTER_MIN && right.spanH <= maxSpan)
  return speaking ? 'on' : 'off'
}
