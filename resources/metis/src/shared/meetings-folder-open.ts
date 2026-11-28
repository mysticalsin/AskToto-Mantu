/**
 * An empty string from the folder opener means the folder opened.
 * A signed-out refusal must not use that empty string.
 */
export const MEETINGS_FOLDER_SIGN_IN = 'Sign in with your Mantu account first.'

/** The graph opener uses this prefix for a failure the page can show. */
export function graphOpenRefusal(reason: string): string {
  return `open-failed:${reason}`
}
