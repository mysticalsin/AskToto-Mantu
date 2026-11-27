import { describe, expect, it } from 'vitest'
import { TEAMS_NOTICE_LINES, TEAMS_NOTICE_TEXT, teamsNoticeCardMessage, teamsNoticeHtml } from './teams-chat-notice'

const IMG = '<img src="../hostedContents/1/$value" width="24" height="24" alt="Métis">'

describe('Teams notice sentence', () => {
  it('is the recording line', () => {
    expect(TEAMS_NOTICE_TEXT).toBe('Métis is recording this call.')
    for (const line of Object.values(TEAMS_NOTICE_LINES)) {
      expect(line).not.toContain("I'm using Métis")
      expect(line).not.toContain('take notes in this meeting')
    }
  })

  it('the success line repeats the recording sentence posted to the chat', () => {
    expect(TEAMS_NOTICE_LINES.posted).toBe(`Told the Teams meeting chat that ${TEAMS_NOTICE_TEXT}`)
    expect(TEAMS_NOTICE_LINES.posted).toContain(TEAMS_NOTICE_TEXT)
    expect(TEAMS_NOTICE_LINES.posted).not.toContain('taking notes')
    for (const [outcome, line] of Object.entries(TEAMS_NOTICE_LINES)) {
      if (outcome === 'posted') continue
      expect(line).not.toContain(TEAMS_NOTICE_TEXT)
    }
  })

  it('escapes text that follows the logo in the HTML body', () => {
    expect(teamsNoticeHtml('a&b<c>d"e\'f')).toBe(`${IMG} a&amp;b&lt;c&gt;d&quot;e&#39;f`)
    expect(teamsNoticeHtml(TEAMS_NOTICE_TEXT)).toBe(`${IMG} ${TEAMS_NOTICE_TEXT}`)
  })

  it('builds one hosted PNG and puts the escaped sentence after the logo', () => {
    const message = teamsNoticeCardMessage('abc+/==')
    expect(message.body).toEqual({ contentType: 'html', content: `${IMG} ${TEAMS_NOTICE_TEXT}` })
    expect(message.hostedContents).toEqual([
      { '@microsoft.graph.temporaryId': '1', contentBytes: 'abc+/==', contentType: 'image/png' }
    ])
    expect(message.hostedContents).toHaveLength(1)
    expect(Object.keys(message)).toEqual(['body', 'hostedContents'])
  })
})
