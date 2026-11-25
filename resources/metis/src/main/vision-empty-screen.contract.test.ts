/**
 * Round 6: a screenshot ask answered by a CLI provider (which cannot read images) is grounded in the on-device text
 * of the frame. When that reader finds nothing (a locked or blank screen) the person is told to show a window and try
 * again, never sent to sign in for company AI.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NO_SCREEN_TEXT_MESSAGE, visionSwitchAdvice } from './vision-advice'

const indexSrc = readFileSync(join(__dirname, 'index.ts'), 'utf8')

describe('empty on-device screen text, CLI provider', () => {
  it('says what to do about the screen, with no sign-in nag', () => {
    expect(NO_SCREEN_TEXT_MESSAGE).toBe(
      "I couldn't read any text on your screen. Make sure the window you want is visible, then try again."
    )
    expect(NO_SCREEN_TEXT_MESSAGE).not.toMatch(/sign in|company AI|Settings/i)
  })

  it('the provider-gap message for a CLI uses it once the text reader came back empty', () => {
    expect(indexSrc).toMatch(/def\.kind === 'cli' && screenTextEmpty\s*\?\s*NO_SCREEN_TEXT_MESSAGE/)
    expect(indexSrc).toMatch(/screenTextEmpty = !\(await ocrCapture\.textOnlyAsk/)
  })

  it('other providers keep the switch advice', () => {
    expect(
      visionSwitchAdvice({ blocked: 'x', candidates: [], isReady: () => false, restricted: false, label: (p) => p })
    ).toMatch(/Sign in for company AI/)
  })
})
