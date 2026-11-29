import { acceptSpeakerName } from './names'
import type { SpeakerObservation } from './types'

export interface OcrTextLine {
  text: string
  x: number
  y: number
  w: number
  h: number
}

const CAPTION_LINE = /^([^:]{2,80}):\s+(\S[\s\S]*)$/

/**
 * Caption lines already cropped to the meeting window.
 * An empty or blank frame (content protection, or a capture with no text) yields nothing.
 * Stacked name-above-words pairs are accepted only in the top or bottom caption band, and only
 * when the frame height is known, so a random label in the middle of the window is not a speaker.
 */
export function observationsFromOcr(
  lines: readonly OcrTextLine[] | null | undefined,
  atMs: number,
  roster: readonly string[] = [],
  frameHeight?: number
): SpeakerObservation[] {
  if (!lines || lines.length === 0) return []
  const usable = lines.filter((line) => typeof line.text === 'string' && line.text.trim().length > 0)
  if (usable.length === 0) return []
  const out: SpeakerObservation[] = []
  const height = frameHeight && frameHeight > 0 ? frameHeight : 0
  for (const line of usable) {
    const inBand = height > 0 && (line.y < height * 0.2 || line.y > height * 0.7)
    const hit = captionFromLine(line.text, roster, !inBand)
    if (hit) out.push({ atMs, kind: 'caption', name: hit.name, text: hit.text })
  }
  if (frameHeight && frameHeight > 0) {
    const ordered = [...usable].sort((a, b) => a.y - b.y || a.x - b.x)
    for (let i = 0; i < ordered.length - 1; i++) {
      const upper = ordered[i]
      const lower = ordered[i + 1]
      const band = upper.y < frameHeight * 0.2 || upper.y > frameHeight * 0.7
      if (!band) continue
      if (lower.y - upper.y > Math.max(upper.h, 8) * 1.8) continue
      const name = acceptSpeakerName(upper.text, roster, false)
      const words = lower.text.trim()
      if (!name || words.length < 8) continue
      if (out.some((item) => item.name === name && item.text === words)) continue
      out.push({ atMs, kind: 'caption', name, text: words.slice(0, 400) })
    }
  }
  return out
}

function captionFromLine(
  raw: string,
  roster: readonly string[],
  requireTwoTokens: boolean
): { name: string; text: string } | null {
  const match = CAPTION_LINE.exec(raw.trim())
  if (!match) return null
  const name = acceptSpeakerName(match[1], roster, requireTwoTokens)
  const text = match[2].replace(/\s+/g, ' ').trim().slice(0, 400)
  if (!name || !text) return null
  return { name, text }
}
