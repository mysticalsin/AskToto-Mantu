/** Canned line when on-device OCR finds nothing. No model is called. */
export const NO_SCREEN_TEXT_MESSAGE =
  "I couldn't read any text on your screen. Make sure the window you want is visible, then try again."

export interface ScreenAskCarrier {
  mode: string
  image?: string
  screenContext?: string
  visionImage?: string
  aboutScreen?: true
}

/**
 * After on-device OCR. Drops a raw vision frame (`image`) after Step-1 OCR.
 * A blank read is 'empty' unless main explicitly attached a Step-2 escalated `visionImage`
 * (for pure charts, diagrams, or photos that passed all privacy gates).
 */
export function settleScreenAsk(req: ScreenAskCarrier): 'empty' | 'continue' {
  const wasVision = req.mode === 'vision'
  const hadPixels = req.image !== undefined
  const text = req.screenContext
  // A meeting tail after the canned line is still an empty read. A shorter prefix is not.
  const wrappedEmpty = typeof text === 'string' && text.startsWith(`${NO_SCREEN_TEXT_MESSAGE}\n\nRecent conversation`)
  const blank = text === NO_SCREEN_TEXT_MESSAGE || wrappedEmpty
  if (wasVision || blank) {
    if (req.image !== undefined) delete req.image
    if (wasVision) {
      req.mode = 'answer'
      req.aboutScreen = true
    }
  }
  const hasEscalatedVisual = typeof req.visionImage === 'string' && req.visionImage.length > 0
  if (blank) {
    if (hasEscalatedVisual) {
      req.screenContext =
        'Visual screen capture attached (image, chart, or diagram with minimal readable text extracted by on-device OCR).'
      return 'continue'
    }
    return 'empty'
  }
  if (wasVision && hadPixels && !(req.screenContext && req.screenContext.trim()) && !hasEscalatedVisual) return 'empty'
  return 'continue'
}
