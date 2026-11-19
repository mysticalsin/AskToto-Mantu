import { z } from 'zod'

/**
 * How long after its end time a countdown the overlay still shows is dropped by the overlay itself: a lost 'end' push
 * must never leave the bar forced open. It is the time main allows a start to become active (AUTOSTART_CONFIRM_MS).
 */
export const MEETING_COUNTDOWN_STALE_MS = 15_000

/** The overlay's 5 s auto record countdown, kept out of ipc.ts so that file does not grow. */
export const MEETING_COUNTDOWN_IPC = {
  /** Main to renderer: show the countdown with a Cancel button. Payload: MeetingCountdownNotice. */
  show: 'meetingCountdown:show',
  /** Main to renderer: the countdown is over (cancelled, started or dropped). Payload: the id. */
  end: 'meetingCountdown:end',
  /** Renderer to main: the countdown is on screen. Payload: { id }. */
  ack: 'meetingCountdown:ack',
  /** Renderer to main: the owner pressed Cancel. Payload: { id }. */
  cancel: 'meetingCountdown:cancel',
  /** Renderer to main: the confirmed countdown was hidden (the document is no longer visible). Payload: { id }. */
  hidden: 'meetingCountdown:hidden'
} as const

export const MeetingCountdownIdSchema = z.object({ id: z.string().min(1).max(64) })

export const MeetingCountdownNoticeSchema = z.object({
  id: z.string().min(1).max(64),
  /** Null while the screen is shared: the overlay then names no meeting. */
  subject: z.string().max(500).nullable(),
  seconds: z.number().int().min(1).max(60),
  /** When the countdown runs out, by main's clock: the overlay shows exactly what main will act on. */
  endsAt: z.number().int().positive()
})
export type MeetingCountdownNotice = z.infer<typeof MeetingCountdownNoticeSchema>
