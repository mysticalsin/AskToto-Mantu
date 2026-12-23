import { formatRecordingConsentNotice, formatRecordingStoppedNotice } from './recording-consent-notice'

/**
 * The sentence Métis posts in a Teams meeting chat, as the signed-in user, when Settings > Calendar >
 * "Tell the Teams meeting chat" is on. Shared so Settings shows exactly the words that will be posted.
 * The chat message places the Métis logo before this sentence.
 */
export const TEAMS_NOTICE_TEXT = 'Métis is recording this call.'

const HTML_ESCAPE: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}

/** Escapes text placed after the logo in the HTML chat body. */
export function escapeTeamsNoticeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPE[ch] ?? ch)
}

const TEAMS_NOTICE_IMG = '<img src="../hostedContents/1/$value" width="60" height="32" alt="Mantu">'

/** The logo tag, a space, then the escaped sentence. The image id is hostedContents temporaryId "1". */
export function teamsNoticeHtml(text: string): string {
  return `${TEAMS_NOTICE_IMG} ${escapeTeamsNoticeHtml(text)}`
}

export interface TeamsNoticeCardMessage {
  body: { contentType: 'html'; content: string }
  hostedContents: [
    {
      '@microsoft.graph.temporaryId': '1'
      contentBytes: string
      contentType: 'image/png'
    }
  ]
}

/** HTML chat message with one inline PNG. Graph matches temporaryId "1" to the img src. */
export function teamsNoticeCardMessage(contentBytes: string): TeamsNoticeCardMessage {
  return {
    body: { contentType: 'html', content: teamsNoticeHtml(TEAMS_NOTICE_TEXT) },
    hostedContents: [
      {
        '@microsoft.graph.temporaryId': '1',
        contentBytes,
        contentType: 'image/png'
      }
    ]
  }
}

export function teamsNoticeTextMessage(): { body: { contentType: 'text'; content: string } } {
  return { body: { contentType: 'text', content: TEAMS_NOTICE_TEXT } }
}

/** Bilingual (English first + user's selected local language) recording consent card for Teams meeting chat. */
export function teamsConsentCardMessage(
  contentBytes: string,
  userLanguage?: string | null,
  systemLocale?: string | null
): TeamsNoticeCardMessage {
  const formatted = formatRecordingConsentNotice(userLanguage, systemLocale)
  return {
    body: {
      contentType: 'html',
      content: `<p>${TEAMS_NOTICE_IMG} <strong>MÉTIS BY MANTU</strong></p>${formatted.html}`
    },
    hostedContents: [
      {
        '@microsoft.graph.temporaryId': '1',
        contentBytes,
        contentType: 'image/png'
      }
    ]
  }
}

export function teamsConsentTextMessage(
  userLanguage?: string | null,
  systemLocale?: string | null
): { body: { contentType: 'text'; content: string } } {
  const formatted = formatRecordingConsentNotice(userLanguage, systemLocale)
  return { body: { contentType: 'text', content: formatted.text } }
}

/** Bilingual recording-stopped notification posted ONLY after recording has successfully stopped. */
export function teamsStoppedCardMessage(
  contentBytes: string,
  userLanguage?: string | null,
  systemLocale?: string | null
): TeamsNoticeCardMessage {
  const formatted = formatRecordingStoppedNotice(userLanguage, systemLocale)
  return {
    body: {
      contentType: 'html',
      content: `<p>${TEAMS_NOTICE_IMG} <strong>MÉTIS BY MANTU</strong></p>${formatted.html}`
    },
    hostedContents: [
      {
        '@microsoft.graph.temporaryId': '1',
        contentBytes,
        contentType: 'image/png'
      }
    ]
  }
}

export function teamsStoppedTextMessage(
  userLanguage?: string | null,
  systemLocale?: string | null
): { body: { contentType: 'text'; content: string } } {
  const formatted = formatRecordingStoppedNotice(userLanguage, systemLocale)
  return { body: { contentType: 'text', content: formatted.text } }
}

/** What the person is told about the attempt, one sentence per outcome (the `off` outcome posts and says nothing). */
export const TEAMS_NOTICE_LINES = {
  posted: `Told the Teams meeting chat that ${TEAMS_NOTICE_TEXT}`,
  'already-told': 'The Teams meeting chat was already told for this meeting.',
  'no-token':
    'No notice posted: Métis has no permission to post in Teams. Tell the people on the call that you are recording.',
  'no-teams-meeting':
    'No recording notice was posted. Tell the people on the call that you are recording and ask if they agree.',
  'two-meetings':
    'Two Teams meetings match right now, so no Teams notice was posted. Tell the room yourself that you are recording.',
  unproven:
    'No notice posted: Métis cannot tell that this call is your calendar meeting. Tell the people you are recording.',
  'no-chat': 'No notice posted: the meeting chat was not found. Tell the people on the call that you are recording.',
  failed: 'No notice posted: Teams did not accept it. Tell the people on the call that you are recording.',
  stopped: 'That recording has ended, so nothing was posted.'
} as const

export type TeamsNoticeReport = keyof typeof TEAMS_NOTICE_LINES
