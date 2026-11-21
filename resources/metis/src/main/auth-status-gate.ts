/** A window that is not the main window is not an auth surface. It hears signed out, and nothing is thrown. */
export function authStatusForSender<T>(isMain: boolean, status: () => T): T | { signedIn: false; configured: false; enforced: false } {
  if (!isMain) return { signedIn: false, configured: false, enforced: false }
  return status()
}
