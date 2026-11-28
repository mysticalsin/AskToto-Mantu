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

/** True when the resolved meetings folder is a OneDrive root. An empty or other path is not. */
export function meetingsFolderIsOneDrive(folder: string | null | undefined): boolean {
  if (!folder) return false
  return /(?:^|[\\/])OneDrive(?:Commercial|[\\/.\- ]|$)/i.test(folder)
}

/** The native confirm before publishing a readable wiki. Names OneDrive only when that is the folder. */
export function publishIntelligenceFolderMessage(folder: string | null | undefined): string {
  const place = meetingsFolderIsOneDrive(folder) ? 'OneDrive folder' : 'meetings folder'
  return `This publishes readable meeting intelligence to your ${place}.`
}
