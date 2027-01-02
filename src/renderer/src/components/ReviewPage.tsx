import type { ComponentProps } from 'react'
import { Review } from './Review'
import { SavedChat, type SavedChatProps } from './review/SavedChat'

/** What History opened: a meeting's review, or a saved typed chat, which has none of a meeting's parts. */
export function ReviewPage({
  chat,
  ...meeting
}: ComponentProps<typeof Review> & { chat?: SavedChatProps['turns'] }): JSX.Element {
  return chat ? <SavedChat turns={chat} meta={meeting.meetingMeta} onDone={meeting.onDone} /> : <Review {...meeting} />
}
