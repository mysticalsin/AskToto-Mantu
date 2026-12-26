/**
 * visual-escalation.ts — Step-2 visual escalation policy for Cluely-style screen intelligence.
 *
 * Step 1 is ALWAYS fast, private on-device 1920px OCR (`host.ts`).
 * Step 2 ONLY attaches a compressed screenshot (`req.visionImage`) to a vision-capable provider
 * (Anthropic Claude, OpenAI/Gemini/Grok vision, or Mantu Dust via uploadFile + contentFragment)
 * when on-device OCR alone cannot tell the full story:
 *   - charts, diagrams, slides, Figma designs, dashboards, or photos (picture regions detected)
 *   - insufficient or garbled OCR text
 *   - the user explicitly asks about visual elements (chart, diagram, image, layout, colors, etc.)
 *
 * Background ambient polling NEVER calls this. Blocked/Incognito/password-manager screens NEVER
 * reach this (gated in main/index.ts BEFORE escalation).
 */
import { acceptsImages } from '@shared/model-ladder'

export type VisualEscalationReason =
  | 'none'
  | 'visual-prompt'
  | 'chart-or-picture-regions'
  | 'insufficient-ocr'
  | 'garbled-ocr'

export interface VisualEscalationDecision {
  escalate: boolean
  reason: VisualEscalationReason
  substantiveChars: number
  pictureCount: number
}

const VISUAL_PROMPT_RE =
  /\b(chart|charts|graph|graphs|diagram|diagrams|image|images|picture|pictures|photo|photos|slide|slides|design|mockup|wireframe|layout|color|colour|colors|colours|plot|figure|visual|visuals|logo|icon|graphique|schéma|schema|diapo|visuel|what does (it|this) look like|what is shown|read the chart|explain the diagram)\b/i

const PICTURE_MARKER_RE = /(?:\[Picture or chart|picture or chart|Pictures or charts on screen)/gi

const BOILERPLATE_LINE_RE =
  /^(?:Text visible on the user's screen|Pictures or charts on screen|\[(?:Top bar|Bottom bar|Left sidebar|Main|Right sidebar|Picture or chart)|Recent screen changes:)/i

/** Strips screen-layout framing headers so only actual extracted screen text is measured. */
export function countSubstantiveOcrChars(ocrText: string): number {
  if (!ocrText) return 0
  const cleaned = ocrText
    .split('\n')
    .filter((line) => {
      const t = line.trim()
      if (!t) return false
      if (BOILERPLATE_LINE_RE.test(t)) return false
      if (/^-\s+(?:top|middle|bottom|left|center|right).*(?:picture|chart|image|region)/i.test(t)) return false
      return true
    })
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length
}

/** Counts picture/chart region notices emitted by `formatScreenText`. */
export function countPictureMarkersInOcr(ocrText: string): number {
  if (!ocrText) return 0
  let count = 0
  for (const line of ocrText.split('\n')) {
    const t = line.trim()
    if (/^\[Picture or chart/i.test(t)) count += 1
    else if (/^-\s+(?:top|middle|bottom|left|center|right).*(?:%|wide|tall|picture|chart)/i.test(t)) count += 1
  }
  if (count > 0) return count
  const matches = ocrText.match(PICTURE_MARKER_RE)
  return matches ? Math.min(matches.length, 4) : 0
}

/**
 * Decide whether an explicit user screen ask needs Step-2 visual image escalation on top of Step-1 OCR.
 * Text-rich screens (IDEs, docs, emails, chats, tables) stay 100% OCR-only (`escalate: false`).
 */
export function shouldEscalateScreenVisual(input: {
  ocrText: string
  prompt: string
  pictureCount?: number
  pictureAreaRatio?: number
  garbled?: boolean
}): VisualEscalationDecision {
  const substantiveChars = countSubstantiveOcrChars(input.ocrText)
  const pictureCount = Math.max(input.pictureCount ?? 0, countPictureMarkersInOcr(input.ocrText))
  const area = input.pictureAreaRatio ?? 0

  if (input.garbled) {
    return { escalate: true, reason: 'garbled-ocr', substantiveChars, pictureCount }
  }
  if (VISUAL_PROMPT_RE.test(input.prompt || '')) {
    return { escalate: true, reason: 'visual-prompt', substantiveChars, pictureCount }
  }
  if (area >= 0.16 || (pictureCount >= 2 && substantiveChars < 350) || (pictureCount >= 1 && substantiveChars < 160)) {
    return { escalate: true, reason: 'chart-or-picture-regions', substantiveChars, pictureCount }
  }
  if (substantiveChars < 80) {
    return { escalate: true, reason: 'insufficient-ocr', substantiveChars, pictureCount }
  }
  return { escalate: false, reason: 'none', substantiveChars, pictureCount }
}

/** True when the given provider + model can accept an attached screen JPEG for Step-2 visual analysis. */
export function modelSupportsVision(providerId: string, model: string): boolean {
  const p = (providerId || '').toLowerCase()
  const m = (model || '').toLowerCase()
  if (p === 'local' || p === 'cli') return false
  // The model ladder knows the ids the app ships; the patterns below are only for ids it does not name.
  const listed = acceptsImages(p, model)
  if (listed !== undefined) return listed
  if (p === 'deepseek') return false
  if (p === 'anthropic' || p === 'dust') return true
  if (/deepseek-(chat|reasoner|r1|v3)|gpt-3\.5|o1-mini|text-embedding/i.test(m)) return false
  if (
    /gpt-4o|gpt-4\.1|gpt-4\.5|gpt-[5-9]|(^|\/)o[134](-|$)|gemini|claude|grok-2-vision|grok-4|kimi-k2\.5|pixtral|llava|vision/i.test(
      m
    )
  ) {
    return true
  }
  return p === 'openai' || p === 'google' || p === 'gemini' || p === 'xai'
}
