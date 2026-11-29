/**
 * The sentence Métis posts in a Teams meeting chat, as the signed-in user, when Settings > Calendar >
 * "Tell the Teams meeting chat" is on. Shared so Settings shows exactly the words that will be posted.
 * The chat message places the Métis logo before this sentence.
 */
export const TEAMS_NOTICE_TEXT =
  'This call is being recorded for quality assurance. Please say now if you do not consent.'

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

const TEAMS_NOTICE_IMG = '<img src="../hostedContents/1/$value" width="24" height="24" alt="Métis">'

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

/** What the person is told about the attempt, one sentence per outcome (the `off` outcome posts and says nothing). */
export const TEAMS_NOTICE_LINES = {
  posted: 'Told the Teams meeting chat that this call is being recorded for quality assurance.',
  'already-told': 'The Teams meeting chat was already told for this meeting.',
  'no-token':
    'Sign in with Microsoft in Settings → Meetings before Métis can tell a Teams chat.',
  'no-teams-meeting': 'Could not tell the Teams meeting chat: no single Teams meeting is on your calendar right now.',
  'no-chat': 'Could not find the Teams meeting chat, so nothing was posted.',
  failed: 'Could not post to the Teams meeting chat. Nothing was sent.'
} as const

export type TeamsNoticeReport = keyof typeof TEAMS_NOTICE_LINES
