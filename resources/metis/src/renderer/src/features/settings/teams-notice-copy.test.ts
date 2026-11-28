import { describe, expect, it } from 'vitest'
import { TEAMS_NOTICE_TEXT } from '@shared/teams-chat-notice'
import { teamsChatNoticeDesc } from './teams-notice-copy'

describe('Teams chat notice copy', () => {
  it('stays on by default and names the exact line when a meeting can be heard', () => {
    const text = teamsChatNoticeDesc({ signedIn: true, noAudio: false })
    expect(text.startsWith('On by default.')).toBe(true)
    expect(text).toContain(TEAMS_NOTICE_TEXT)
    expect(text).toContain('when Listen starts in a Teams meeting')
    expect(text).not.toContain('Off by default.')
  })

  it('does not say the notice can post when nothing can be heard', () => {
    const text = teamsChatNoticeDesc({ signedIn: false, noAudio: true })
    expect(text).toBe(
      `On by default. No microphone or speaker was found, so "${TEAMS_NOTICE_TEXT}" cannot be posted.`
    )
    expect(text).not.toContain('after Microsoft sign-in')
    expect(text).not.toContain('when Listen starts')
  })

  it('waits for Microsoft sign-in only when something can be heard', () => {
    expect(teamsChatNoticeDesc({ signedIn: false, noAudio: false })).toContain('after Microsoft sign-in')
    expect(teamsChatNoticeDesc({ signedIn: null, noAudio: false })).not.toContain('after Microsoft sign-in')
  })
})
