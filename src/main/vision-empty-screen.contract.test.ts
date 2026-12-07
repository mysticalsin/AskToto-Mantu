/**
 * A blank screen read tells the person to show a window and try again.
 * It never sends them to sign in, and it never names a vision model.
 */
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'
import { NO_SCREEN_TEXT_MESSAGE } from './features/screen-ocr/empty-screen'

const indexSrc = readModuleSource(__dirname, './index').text

describe('empty on-device screen text', () => {
  it('says what to do about the screen, with no sign-in nag', () => {
    expect(NO_SCREEN_TEXT_MESSAGE).toBe(
      "I couldn't read any text on your screen. Make sure the window you want is visible, then try again."
    )
    expect(NO_SCREEN_TEXT_MESSAGE).not.toMatch(/sign in|company AI|Settings/i)
  })

  it('stops the ask before a model is called', () => {
    expect(indexSrc).toMatch(
      /settleScreenAsk\(req\) === 'empty'\) return askTurns\.fail\(req\.id, NO_SCREEN_TEXT_MESSAGE\)/
    )
    expect(indexSrc).not.toMatch(/screenTextEmpty/)
    expect(indexSrc).not.toMatch(/visionSwitchAdvice/)
  })
})
