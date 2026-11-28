/**
 * An empty string from the folder opener means the folder opened.
 * A signed-out refusal must not use that empty string.
 */
export const MEETINGS_FOLDER_SIGN_IN = 'Sign in with your Mantu account first.'

/** A name that is not one of Métis's own meeting files. An empty opener result would look like success. */
export const MEETING_FILE_CANNOT_OPEN = 'That meeting file cannot be opened.'

/** The graph opener uses this prefix for a failure the page can show. */
export function graphOpenRefusal(reason: string): string {
  return `open-failed:${reason}`
}
