/**
 * The sentence Métis posts in a Teams meeting chat, as the signed-in user, when Settings > Calendar >
 * "Tell the Teams meeting chat" is on. Shared so Settings shows exactly the words that will be posted.
 * The chat message shows the Métis logo and this sentence as its title.
 */
export const TEAMS_NOTICE_TEXT = 'Métis is recording this call.'

/**
 * Asked right after the sentence. A refusal typed in the chat stops the recording (main/teams-chat-consent.ts).
 * English then French, one line each: most Mantu rooms are French-speaking.
 */
export const TEAMS_CONSENT_QUESTION_EN = 'Reply "no" here if you object, and recording stops.'
export const TEAMS_CONSENT_QUESTION_FR =
  "Métis enregistre cet appel. Répondez « non » ici si vous vous y opposez : l'enregistrement s'arrêtera."

/** The message lines, in order: the sentence (shown as the title), then the consent question in each language. */
export const TEAMS_NOTICE_LINES_POSTED = [TEAMS_NOTICE_TEXT, TEAMS_CONSENT_QUESTION_EN, TEAMS_CONSENT_QUESTION_FR] as const

/** The whole chat message as plain text, one line each. */
export const TEAMS_NOTICE_MESSAGE = TEAMS_NOTICE_LINES_POSTED.join('\n')

const HTML_ESCAPE: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}

/** Escapes text placed in the HTML chat body. */
export function escapeTeamsNoticeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPE[ch] ?? ch)
}

// Teams ignores width/height attributes on hosted images and frames them at full size; the inline style keeps the
// logo icon-sized, on the title's line.
const TEAMS_NOTICE_IMG =
  '<img src="../hostedContents/1/$value" alt="Métis" width="28" height="28" ' +
  'style="width:28px; height:28px; vertical-align:middle">'

/** Logo and bold title on the first line, then one paragraph per further line, all escaped. Image id: temporaryId "1". */
export function teamsNoticeHtml(title: string, ...lines: string[]): string {
  const head = `<p>${TEAMS_NOTICE_IMG}&nbsp;<strong>${escapeTeamsNoticeHtml(title)}</strong></p>`
  return head + lines.map((line) => `<p>${escapeTeamsNoticeHtml(line)}</p>`).join('')
}

/** The HTML chat body Métis posts. */
export const TEAMS_NOTICE_HTML = teamsNoticeHtml(...TEAMS_NOTICE_LINES_POSTED)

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
    body: { contentType: 'html', content: TEAMS_NOTICE_HTML },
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
  return { body: { contentType: 'text', content: TEAMS_NOTICE_MESSAGE } }
}

/** What the person is told about the attempt, one sentence per outcome (the `off` outcome posts and says nothing). */
export const TEAMS_NOTICE_LINES = {
  posted: `Told the Teams meeting chat that ${TEAMS_NOTICE_TEXT}`,
  'already-told': 'The Teams meeting chat was already told for this meeting.',
  'no-token':
    'Could not tell the Teams meeting chat: Métis has no permission to post there. Ask your IT admin to allow it.',
  'no-teams-meeting': 'Could not tell the Teams meeting chat: no single Teams meeting is on your calendar right now.',
  'no-chat': 'Could not find the Teams meeting chat, so nothing was posted.',
  failed: 'Could not post to the Teams meeting chat. Nothing was sent.'
} as const

export type TeamsNoticeReport = keyof typeof TEAMS_NOTICE_LINES
