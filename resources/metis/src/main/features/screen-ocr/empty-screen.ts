/** Canned line when on-device OCR finds nothing. No model is called. */
export const NO_SCREEN_TEXT_MESSAGE =
  "I couldn't read any text on your screen. Make sure the window you want is visible, then try again."

export interface ScreenAskCarrier {
  mode: string
  image?: string
  screenContext?: string
}

/**
 * After on-device OCR. Drops a vision frame so no model receives pixels.
 * A blank read is 'empty': the canned line, and the caller must not call a model.
 */
export function settleScreenAsk(req: ScreenAskCarrier): 'empty' | 'continue' {
  const wasVision = req.mode === 'vision'
  const hadPixels = req.image !== undefined
  const text = req.screenContext
  // A meeting tail after the canned line is still an empty read. A shorter prefix is not.
  const wrappedEmpty =
    typeof text === 'string' && text.startsWith(`${NO_SCREEN_TEXT_MESSAGE}\n\nRecent conversation`)
  const blank = text === NO_SCREEN_TEXT_MESSAGE || wrappedEmpty
  if (wasVision || blank) {
    if (req.image !== undefined) delete req.image
    if (wasVision) req.mode = 'answer'
  }
  if (blank) return 'empty'
  if (wasVision && hadPixels && !(req.screenContext && req.screenContext.trim())) return 'empty'
  return 'continue'
}
