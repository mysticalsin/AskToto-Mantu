import { describe, expect, it } from 'vitest'
import { applyAmbientScreenContext } from '../../features/context-grants'
import { NO_SCREEN_TEXT_MESSAGE, settleScreenAsk } from './empty-screen'

describe('empty OCR with a meeting tail', () => {
  it('does not continue to a model when the canned line is wrapped with recent speech', () => {
    const req: {
      mode: string
      wantsScreenContext: boolean
      transcript: string
      prompt: string
      image?: string
      screenContext?: string
    } = {
      mode: 'answer',
      wantsScreenContext: true,
      transcript: 'We should ship on Friday',
      prompt: 'What is on my screen?',
      image: 'QUJD'
    }
    applyAmbientScreenContext(req, {
      fresh: () => ({ description: NO_SCREEN_TEXT_MESSAGE }),
      settings: { redactSensitive: false, screenAsk: true },
      log: () => undefined
    })
    expect(req.screenContext?.startsWith(NO_SCREEN_TEXT_MESSAGE)).toBe(true)
    expect(req.screenContext).not.toBe(NO_SCREEN_TEXT_MESSAGE)
    expect(settleScreenAsk(req)).toBe('empty')
    expect(req.image).toBeUndefined()
  })

  it('stops a vision frame whose context is only the canned line plus the speech header', () => {
    const req = {
      mode: 'vision',
      image: 'QUJD',
      screenContext: `${NO_SCREEN_TEXT_MESSAGE}\n\nRecent conversation`
    }
    expect(settleScreenAsk(req)).toBe('empty')
    expect(req.mode).toBe('answer')
    expect(req.image).toBeUndefined()
    expect(JSON.stringify(req)).not.toContain('QUJD')
  })

  it('keeps going when the canned line is followed by something other than recent speech', () => {
    const req = {
      mode: 'vision',
      image: 'QUJD',
      screenContext: `${NO_SCREEN_TEXT_MESSAGE}\n\nNotes from the board`
    }
    expect(settleScreenAsk(req)).toBe('continue')
    expect(req.mode).toBe('answer')
    expect(req.image).toBeUndefined()
    expect(req.screenContext).toContain('Notes from the board')
  })
})
