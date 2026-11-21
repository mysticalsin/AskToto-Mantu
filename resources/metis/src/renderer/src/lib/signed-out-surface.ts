/**
 * Owner surfaces stay quiet while signed out. The ask message is the same sentence main already sends.
 */
export const SIGNED_OUT_ASK = 'Sign in with your Mantu account to use Métis.'

/** True only when auth status says this window is signed in. A refused status call counts as signed out. */
export async function ownerSessionOpen(): Promise<boolean> {
  const auth = window.toto?.authStatus
  if (!auth) return true
  try {
    return (await auth()).signedIn === true
  } catch {
    return false
  }
}
