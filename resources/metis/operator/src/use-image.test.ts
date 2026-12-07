import { describe, expect, it } from 'vitest'
import { parseUseBody } from './use'

const SCREENSHOT_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const screenshotRefusal = {
  ok: false,
  error: 'screenshots are not accepted on Operator use',
  status: 400
}

describe('parseUseBody screenshot refusal', () => {
  it('rejects vision mode with no image and does not keep the question', () => {
    const result = parseUseBody(
      JSON.stringify({
        provider: 'anthropic',
        model: 'claude',
        mode: 'vision',
        messages: [{ role: 'user', content: 'private-question-token' }]
      })
    )
    expect(result).toEqual(screenshotRefusal)
    expect(JSON.stringify(result)).not.toContain('private-question-token')
  })

  it('rejects vision mode when the vision flag is false and no image is attached', () => {
    expect(
      parseUseBody(
        JSON.stringify({
          provider: 'openai',
          model: 'gpt-4o-mini',
          vision: false,
          mode: 'vision',
          messages: [{ role: 'user', content: 'hi' }]
        })
      )
    ).toEqual(screenshotRefusal)
  })

  it('rejects vision mode when image is null', () => {
    expect(
      parseUseBody(
        JSON.stringify({
          provider: 'openai',
          model: 'gpt-4o-mini',
          mode: 'vision',
          image: null,
          messages: [{ role: 'user', content: 'hi' }]
        })
      )
    ).toEqual(screenshotRefusal)
  })

  it('rejects a vision-mode body with no provider the same way as vision: true', () => {
    expect(parseUseBody(JSON.stringify({ mode: 'vision' }))).toEqual(screenshotRefusal)
    expect(parseUseBody(JSON.stringify({ vision: true }))).toEqual(screenshotRefusal)
  })

  it('rejects a vision mode written with different case or surrounding spaces', () => {
    for (const mode of ['Vision', 'VISION', ' vision ', 'vision\n']) {
      const result = parseUseBody(
        JSON.stringify({
          provider: 'openai',
          model: 'gpt-4o-mini',
          mode,
          messages: [{ role: 'user', content: 'private-question-token' }]
        })
      )
      expect(result, mode).toEqual(screenshotRefusal)
      expect(JSON.stringify(result), mode).not.toContain('private-question-token')
    }
  })

  it('refuses a PNG screenshot and does not keep the bytes', () => {
    const result = parseUseBody(
      JSON.stringify({
        provider: 'openai',
        model: 'gpt-4o-mini',
        mode: 'vision',
        image: { mimeType: 'image/png', data: SCREENSHOT_PNG },
        messages: [{ role: 'user', content: 'Read this screen.' }]
      })
    )
    expect(result).toEqual(screenshotRefusal)
    expect(JSON.stringify(result)).not.toContain(SCREENSHOT_PNG)
  })
})
