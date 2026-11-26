// Which chat messages count as an objection. The announcement every Métis bot posts contains the stop phrase, so a bot
// must never read another Métis bot's announcement as a participant objecting (two organisations' bots in one meeting,
// or an old and a new holder of one organisation overlapping during a takeover). Humans always win.
import { isMetisBotName, stripAnnouncements } from './announcement'
import { detectObjection } from './objection'
import type { ObjectionMatch } from './objection'
import type { Participant } from './types'

/**
 * Runs objection detection on one chat message, knowing who sent it.
 *
 *  - A sender the provider marks as a bot is ignored (adapter contract: every Métis bot is flagged `isBot`).
 *  - A known human is evaluated on the whole text, so a person who pastes the announcement (and so types the phrase), or
 *    quotes "stop recording" in a sentence, is an objection. Recall beats precision: a false positive costs the notes.
 *  - A sender whose display name is a Métis bot name, or one no longer in the roster (a bot that already left, or a
 *    roster that lags the chat), is evaluated on the text left AFTER every announcement template is cut out. So its
 *    own announcement never counts, while an added "stop" by a person who renamed themselves, or who typed it and left,
 *    still does.
 */
export function detectChatObjection(sender: Participant | undefined, text: string): ObjectionMatch | null {
  if (sender?.isBot) return null
  if (sender && !isMetisBotName(sender.name)) return detectObjection(text)
  return detectObjection(stripAnnouncements(text))
}
