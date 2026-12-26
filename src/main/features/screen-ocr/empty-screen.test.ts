import { describe, expect, it } from 'vitest'
import { NO_SCREEN_TEXT_MESSAGE, settleScreenAsk } from './empty-screen'

describe('settleScreenAsk', () => {
  it('stops a blank read and drops the frame', () => {
    const req = { mode: 'vision', image: 'QUJD', screenContext: NO_SCREEN_TEXT_MESSAGE }
    expect(settleScreenAsk(req)).toBe('empty')
    expect(req.mode).toBe('answer')
    expect(req.image).toBeUndefined()
    expect(NO_SCREEN_TEXT_MESSAGE).not.toMatch(/sign in|company AI|can't read screenshots/i)
  })

  it('keeps OCR text and still drops a leftover vision frame', () => {
    const req = { mode: 'vision', image: 'QUJD', screenContext: 'board notes' }
    expect(settleScreenAsk(req)).toBe('continue')
    expect(req.mode).toBe('answer')
    expect(req.image).toBeUndefined()
    expect(req.screenContext).toBe('board notes')
  })

  it('leaves a typed answer that never carried a frame', () => {
    const req = { mode: 'answer', prompt: 'What is the capital of Portugal?' }
    expect(settleScreenAsk(req)).toBe('continue')
    expect(req).toEqual({ mode: 'answer', prompt: 'What is the capital of Portugal?' })
  })

  it('a blank background read is the canned line', () => {
    const req = { mode: 'answer', screenContext: NO_SCREEN_TEXT_MESSAGE }
    expect(settleScreenAsk(req)).toBe('empty')
    expect(req.mode).toBe('answer')
  })

  it('a vision frame with no text is empty and keeps no pixels', () => {
    const req = { mode: 'vision', image: 'QUJD' }
    expect(settleScreenAsk(req)).toBe('empty')
    expect(req.mode).toBe('answer')
    expect(req.image).toBeUndefined()
    expect(JSON.stringify(req)).not.toContain('QUJD')
  })

  it('ignores a non-vision image field that is not a screen read', () => {
    const req = { mode: 'answer', image: 'QUJD', screenContext: 'already read' }
    expect(settleScreenAsk(req)).toBe('continue')
    expect(req.image).toBe('QUJD')
  })

  it('treats whitespace-only screen text on a vision frame as empty', () => {
    const req = { mode: 'vision', image: 'QUJD', screenContext: ' \n\t' }
    expect(settleScreenAsk(req)).toBe('empty')
    expect(req.mode).toBe('answer')
    expect(req.image).toBeUndefined()
    expect(JSON.stringify(req)).not.toContain('QUJD')
  })

  it('continues a vision ask that never brought a frame', () => {
    const req = { mode: 'vision', prompt: 'hello' }
    expect(settleScreenAsk(req)).toBe('continue')
    expect(req.mode).toBe('answer')
    expect('image' in req).toBe(false)
  })

  it('does not treat a prefix of the canned line as an empty read', () => {
    const req = { mode: 'vision', image: 'QUJD', screenContext: "I couldn't read" }
    expect(settleScreenAsk(req)).toBe('continue')
    expect(req.mode).toBe('answer')
    expect(req.image).toBeUndefined()
    expect(req.screenContext).toBe("I couldn't read")
  })

  it('drops pixels when a non-vision ask already carries the canned empty line', () => {
    const req = { mode: 'answer', image: 'QUJD', screenContext: NO_SCREEN_TEXT_MESSAGE }
    expect(settleScreenAsk(req)).toBe('empty')
    expect(req.image).toBeUndefined()
    expect(JSON.stringify(req)).not.toContain('QUJD')
  })
})
