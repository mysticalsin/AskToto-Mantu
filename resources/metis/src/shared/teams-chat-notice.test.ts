import { describe, expect, it } from 'vitest'
import {
  TEAMS_CONSENT_QUESTION_EN,
  TEAMS_CONSENT_QUESTION_FR,
  TEAMS_NOTICE_HTML,
  TEAMS_NOTICE_LINES,
  TEAMS_NOTICE_MESSAGE,
  TEAMS_NOTICE_TEXT,
  teamsNoticeCardMessage,
  teamsNoticeHtml,
  teamsNoticeTextMessage
} from './teams-chat-notice'

const IMG =
  '<img src="../hostedContents/1/$value" alt="Métis" width="28" height="28" ' +
  'style="width:28px; height:28px; vertical-align:middle">'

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

  it('puts the logo and bold sentence on the first line, then the question in English and French', () => {
    expect(TEAMS_NOTICE_HTML).toBe(
      `<p>${IMG}&nbsp;<strong>Métis is recording this call.</strong></p>` +
        '<p>Reply &quot;no&quot; here if you object, and recording stops.</p>' +
        '<p>Métis enregistre cet appel. Répondez « non » ici si vous vous y opposez : l&#39;enregistrement s&#39;arrêtera.</p>'
    )
    expect(teamsNoticeHtml('a&b<c>', 'd"e\'f')).toBe(`<p>${IMG}&nbsp;<strong>a&amp;b&lt;c&gt;</strong></p><p>d&quot;e&#39;f</p>`)
    expect(teamsNoticeTextMessage().body.content).toBe(
      `${TEAMS_NOTICE_TEXT}\n${TEAMS_CONSENT_QUESTION_EN}\n${TEAMS_CONSENT_QUESTION_FR}`
    )
    expect(TEAMS_NOTICE_MESSAGE).toBe(teamsNoticeTextMessage().body.content)
  })

  it('builds one hosted PNG and puts the escaped sentence after the logo', () => {
    const message = teamsNoticeCardMessage('abc+/==')
    expect(message.body).toEqual({ contentType: 'html', content: TEAMS_NOTICE_HTML })
    expect(message.hostedContents).toEqual([
      { '@microsoft.graph.temporaryId': '1', contentBytes: 'abc+/==', contentType: 'image/png' }
    ])
    expect(message.hostedContents).toHaveLength(1)
    expect(Object.keys(message)).toEqual(['body', 'hostedContents'])
  })
})
