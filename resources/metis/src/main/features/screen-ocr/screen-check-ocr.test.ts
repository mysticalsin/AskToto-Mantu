import { describe, expect, it, vi } from 'vitest'
import { NO_SCREEN_TEXT_MESSAGE } from '../../vision-advice'
import { screenCheckFromOcr } from './screen-check-ocr'

const FRAME = 'FRAME_PIXELS_NOT_A_MODEL_PAYLOAD'

describe('screenCheckFromOcr', () => {
  it('passes when on-device OCR returns text and never returns the frame', async () => {
    const read = vi.fn(async () => 'Settings window with a gear and a sample board')
    const result = await screenCheckFromOcr(FRAME, read)
    expect(read).toHaveBeenCalledWith(FRAME)
    expect(result.label).toBe('On-device OCR')
    expect(result.text.startsWith('VISION_OK ')).toBe(true)
    expect(result.text).toContain('Settings')
    expect(JSON.stringify(result)).not.toContain(FRAME)
  })

  it('fails closed when the reader returns nothing, blanks, or throws', async () => {
    for (const read of [async () => null, async () => '   ', async () => NO_SCREEN_TEXT_MESSAGE, async () => {
      throw new Error('helper down')
    }]) {
      const result = await screenCheckFromOcr(FRAME, read)
      expect(result.text).toBe('')
      expect(result.label).toBe('On-device OCR')
      expect(JSON.stringify(result)).not.toContain(FRAME)
    }
    const missing = await screenCheckFromOcr(FRAME, undefined)
    expect(missing.text).toBe('')
  })

  it('names the system fallback after a read that used it', async () => {
    const read = vi.fn(async () => 'Settings sample')
    const result = await screenCheckFromOcr(FRAME, read, () => 'On-device OCR (system fallback)')
    expect(read).toHaveBeenCalledWith(FRAME)
    expect(result.label).toBe('On-device OCR (system fallback)')
    expect(result.text.startsWith('VISION_OK ')).toBe(true)
    expect(JSON.stringify(result)).not.toContain(FRAME)
  })
})
