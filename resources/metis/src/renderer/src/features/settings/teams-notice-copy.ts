import { TEAMS_NOTICE_TEXT } from '@shared/teams-chat-notice'

/** The Teams chat row. It stays on by default. With nothing to hear, it cannot post. */
export function teamsChatNoticeDesc(input: { signedIn: boolean | null; noAudio: boolean | null }): string {
  if (input.noAudio == null) return 'Checking whether a microphone or speaker is connected.'
  if (input.noAudio) {
    return `On by default. No microphone or speaker was found, so "${TEAMS_NOTICE_TEXT}" cannot be posted.`
  }
  if (input.signedIn === false) {
    return `On by default. Posts this once, as you, when Listen starts in a Teams meeting, after Microsoft sign-in: "${TEAMS_NOTICE_TEXT}"`
  }
  return `On by default. Posts this once, as you, when Listen starts in a Teams meeting: "${TEAMS_NOTICE_TEXT}"`
}
