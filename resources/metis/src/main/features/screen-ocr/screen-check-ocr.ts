/**
 * Settings screen-capture self-check. The frame is read on device. The result is a short verdict,
 * never the pixels.
 */
import { NO_SCREEN_TEXT_MESSAGE } from '../../vision-advice'

const LABEL = 'On-device OCR'
const WORDS = 8

export async function screenCheckFromOcr(
  image: string,
  read: ((frame: string) => Promise<string | null>) | undefined,
  labelAfterRead?: () => string
): Promise<{ text: string; label: string }> {
  if (!read) return { text: '', label: LABEL }
  let raw = ''
  try {
    raw = (await read(image)) ?? ''
  } catch {
    raw = ''
  }
  const label = labelAfterRead?.() ?? LABEL
  const usable = raw.trim()
  if (!usable || usable === NO_SCREEN_TEXT_MESSAGE) return { text: '', label }
  const words = usable.split(/\s+/).slice(0, WORDS).join(' ')
  return { text: `VISION_OK ${words}`, label }
}
