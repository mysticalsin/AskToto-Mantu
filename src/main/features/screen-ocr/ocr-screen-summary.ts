/**
 * ocr-screen-summary.ts: formats raw or layout-tagged on-device OCR text into readable Markdown
 * when no uncapped or healthy LLM can answer a screen capture. Pure and deterministic: no network,
 * no clock, no model calls.
 */
import { DEFAULT_SCREEN_PROMPT } from './vision-fallback'

const CAPTURE_DEFAULT_PROMPT = 'Help me with what is on my screen.'
const LAYOUT_PREAMBLE = /^Text visible on the user's screen \(on-device OCR[^\n]*\n?/i
const COORD_TAG = /^\[\d+-\d+%,\s*\d+-\d+%\]\s*/
const PICTURE_PLACEHOLDER = /^picture, chart or video \(not described\)$/i
const LEADING_BULLET = /^(?:[-*•·▪▸►]\s+)+/
const MAX_HEADINGS = 5
const MAX_KEY_LINES = 24
const FOLLOW_UP_NOTE =
  '_Connect an active AI model in Settings to ask follow-up questions about this screen capture._'

function normalizeSpace(line: string): string {
  return line.replace(/[ \t]+/g, ' ').trim()
}

function isDefaultScreenPrompt(prompt?: string): boolean {
  const clean = normalizeSpace(prompt ?? '').toLowerCase()
  if (!clean) return true
  return clean === CAPTURE_DEFAULT_PROMPT.toLowerCase() || clean === DEFAULT_SCREEN_PROMPT.toLowerCase()
}

function looksLikeTitle(line: string): boolean {
  return line.length > 0 && line.length <= 80 && !/[.!?]$/.test(line)
}

/**
 * Turns on-device OCR text into a concise, deduplicated Markdown summary that always gives the
 * user what Métis read on screen even when every LLM is capped, offline, or unconfigured.
 */
export function formatOcrScreenFallback(ocrText: string, prompt?: string): string {
  const stripped = ocrText.replace(/\r\n/g, '\n').replace(LAYOUT_PREAMBLE, '')
  const rawLines = stripped.split('\n')

  const seen = new Set<string>()
  const headings: string[] = []
  const items: string[] = []
  let inPicturesSection = false

  for (const raw of rawLines) {
    const withoutCoords = normalizeSpace(raw.replace(COORD_TAG, ''))
    if (!withoutCoords || withoutCoords === '[…]' || withoutCoords === '...') continue
    if (/^Pictures on screen:?$/i.test(withoutCoords)) {
      inPicturesSection = true
      continue
    }
    if (inPicturesSection && PICTURE_PLACEHOLDER.test(withoutCoords)) continue
    if (PICTURE_PLACEHOLDER.test(withoutCoords)) continue
    inPicturesSection = false

    const explicitHeading = withoutCoords.startsWith('# ')
    const text = normalizeSpace(
      explicitHeading ? withoutCoords.slice(2) : withoutCoords.replace(LEADING_BULLET, '')
    )
    if (!text) continue

    const dedupeKey = text.toLowerCase()
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)

    if (explicitHeading) headings.push(text)
    else items.push(text)
  }

  if (headings.length === 0 && items.length > 1 && looksLikeTitle(items[0]!)) {
    headings.push(items.shift()!)
  }

  const sections: string[] = ['**On your screen (on-device OCR)**']
  const visibleHeadings = headings.slice(0, MAX_HEADINGS)
  if (visibleHeadings.length > 0) {
    sections.push(visibleHeadings.map((h) => `### ${h}`).join('\n'))
  }

  const visibleItems = items.slice(0, MAX_KEY_LINES)
  if (visibleItems.length > 0) {
    sections.push(visibleItems.map((line) => `- ${line}`).join('\n'))
  } else if (visibleHeadings.length === 0) {
    sections.push('No readable text was extracted from this capture.')
  }

  const omitted = Math.max(0, headings.length - visibleHeadings.length) + Math.max(0, items.length - visibleItems.length)
  if (omitted > 0) {
    sections.push(`_${omitted} additional ${omitted === 1 ? 'line' : 'lines'} captured on device._`)
  }

  if (!isDefaultScreenPrompt(prompt)) {
    sections.push(FOLLOW_UP_NOTE)
  }

  return sections.join('\n\n')
}
