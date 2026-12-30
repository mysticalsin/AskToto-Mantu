import { describe, expect, it, vi } from 'vitest'
import { NO_SCREEN_TEXT_MESSAGE } from './empty-screen'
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

  it('quotes the words on the screen, not the header and position tags written for a model', async () => {
    const read = async () =>
      "Text visible on the user's screen (on-device OCR, may contain small misreads). Blocks are in reading order.\n" +
      '[2-30%, 3-6%] # Quarterly board\n[2-60%, 10-20%]\nOpen items | 4\n[…]\n' +
      'Pictures on screen:\n[50-90%, 30-80%] picture, chart or video (not described)'
    const result = await screenCheckFromOcr(FRAME, read)
    expect(result.text).toBe('VISION_OK Quarterly board Open items | 4')
  })

  it('fails closed when the reader returns nothing, blanks, or throws', async () => {
    for (const read of [
      async () => null,
      async () => '   ',
      async () => NO_SCREEN_TEXT_MESSAGE,
      async () => {
        throw new Error('helper down')
      }
    ]) {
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
