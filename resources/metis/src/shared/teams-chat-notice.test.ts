import { describe, expect, it } from 'vitest'
import {
  TEAMS_NOTICE_LINES,
  TEAMS_NOTICE_TEXT,
  teamsConsentCardMessage,
  teamsConsentTextMessage,
  teamsNoticeCardMessage,
  teamsNoticeHtml,
  teamsStoppedCardMessage,
  teamsStoppedTextMessage
} from './teams-chat-notice'

const IMG = '<img src="../hostedContents/1/$value" width="60" height="32" alt="Mantu">'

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

  it('builds the bilingual English-first consent and stopped cards with the Mantu logo hostedContent', () => {
    const consent = teamsConsentCardMessage('bWFudHU=', 'French', 'en-US')
    expect(consent.body.contentType).toBe('html')
    expect(consent.body.content).toContain(IMG)
    expect(consent.body.content).toContain('MÉTIS BY MANTU')
    expect(consent.body.content).toContain('ENGLISH')
    expect(consent.body.content).toContain('FRANÇAIS')
    expect(consent.body.content.indexOf('ENGLISH')).toBeLessThan(consent.body.content.indexOf('FRANÇAIS'))
    expect(consent.body.content).toContain('I do not consent')
    expect(consent.body.content).toContain('Je ne consens pas')
    expect(consent.hostedContents).toEqual([
      { '@microsoft.graph.temporaryId': '1', contentBytes: 'bWFudHU=', contentType: 'image/png' }
    ])

    const consentText = teamsConsentTextMessage('Spanish', 'en-US')
    expect(consentText.body.contentType).toBe('text')
    expect(consentText.body.content).toContain('No doy mi consentimiento')

    const stopped = teamsStoppedCardMessage('bWFudHU=', 'Portuguese', 'en-US')
    expect(stopped.body.contentType).toBe('html')
    expect(stopped.body.content).toContain(IMG)
    expect(stopped.body.content).toContain('Métis has stopped recording because a participant did not consent.')
    expect(stopped.body.content).toContain('O Métis interrompeu a gravação porque um participante não consentiu.')

    const stoppedText = teamsStoppedTextMessage('French', 'en-US')
    expect(stoppedText.body.contentType).toBe('text')
    expect(stoppedText.body.content).toContain("Métis a arrêté l'enregistrement")
  })
})
