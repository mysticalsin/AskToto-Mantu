/**
 * `openMeetingsFolder` resolves to an empty string when the folder opened, or to one plain sentence saying why it did
 * not. The folder opens in the system file manager, which can sit behind the app, so the page says what happened.
 */
export const MEETINGS_FOLDER_OPENED = 'Opened the meetings folder.'

export function meetingsFolderOutcome(result: string | null | undefined): { ok: boolean; text: string } {
  return result ? { ok: false, text: result } : { ok: true, text: MEETINGS_FOLDER_OPENED }
}
