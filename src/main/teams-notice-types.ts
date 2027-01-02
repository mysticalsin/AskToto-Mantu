import type { ConsentNoticeLocale } from '@shared/recording-consent-notice'
import type { CalendarEventLite } from './teams-notice-calendar'

export type TeamsNoticeOutcome =
  | 'posted'
  | 'off'
  | 'already-told'
  | 'no-token'
  | 'no-teams-meeting'
  | 'two-meetings'
  | 'unproven'
  | 'stopped'
  | 'no-chat'
  | 'failed'

/** A line that stays until dismissed, with one button per meeting whose chat the person may choose. */
export interface TeamsNoticeExtra {
  sticky?: true
  offers?: string[]
  withdrawn?: true
}

export interface TeamsNoticeDeps {
  now: () => number
  getToken: (scopes: string[]) => Promise<string | null>
  fetch: typeof fetch
  log: (message: string) => void
  /** Shows the person the outcome as one line (the overlay's own notice line). */
  notify?: (line: string, extra?: TeamsNoticeExtra) => void
  /** The person turned the listening reminder off. */
  reminderOff?: () => boolean
  /** A Microsoft account is connected: without a token its calendar could not be read, which is not "no meeting". */
  signedIn?: () => boolean
  /** Takes the waiting line back: the recording it spoke about is over. */
  withdraw?: () => void
  /** Open window titles, the evidence of which call is running. Unset or null proves nothing. */
  callTitles?: () => Promise<readonly string[] | null>
  /** Test seam: directory of the told-thread file. Production uses userData. */
  toldDir?: string
  /** Logo bytes. Production leaves this unset and reads the packaged PNG. */
  readLogo?: () => Promise<Buffer>
  /**
   * Calendar rows already in hand. When this is set, that array is the whole answer and Graph is not
   * read to decide whether a meeting is happening. Omit it to read the calendar.
   */
  knownEvents?: () => readonly CalendarEventLite[] | null | undefined
  /** Test seam: opt into the production bilingual consent payload with custom deps. */
  bilingualConsent?: boolean
  userLanguage?: string | null
  systemLocale?: string | null
  /** Test seam: called on a participant's objection. Production tells every window (IPC.consentObjection). */
  onObjection?: (locale: ConsentNoticeLocale, phrase: string) => void
}
