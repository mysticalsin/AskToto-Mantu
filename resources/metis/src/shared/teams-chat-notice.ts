/**
 * The one line Métis posts in a Teams meeting chat, as the signed-in user, when the user has turned on
 * Settings > Calendar > "Tell the Teams meeting chat". Shared so Settings shows exactly what will be posted.
 */
export const TEAMS_NOTICE_TEXT =
  "I'm using Métis to take notes in this meeting (live transcript and summary). Tell me if you'd rather I didn't."

/** What the person is told about the attempt, one sentence per outcome (the `off` outcome posts and says nothing). */
export const TEAMS_NOTICE_LINES = {
  posted: 'Told the Teams meeting chat that Métis is taking notes.',
  'already-told': 'The Teams meeting chat was already told for this meeting.',
  'no-token': 'Could not tell the Teams meeting chat: Métis has no permission to post there. Ask your IT admin to allow it.',
  'no-teams-meeting': 'Could not tell the Teams meeting chat: no single Teams meeting is on your calendar right now.',
  'no-chat': 'Could not find the Teams meeting chat, so nothing was posted.',
  failed: 'Could not post to the Teams meeting chat. Nothing was sent.'
} as const

export type TeamsNoticeReport = keyof typeof TEAMS_NOTICE_LINES
