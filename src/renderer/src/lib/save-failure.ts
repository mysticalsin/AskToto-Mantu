// Errors cross the IPC boundary wrapped as "Error invoking remote method '<channel>': ...": plumbing the
// user must never be shown. Shared by the save path below. Screen capture uses the same wrapper.
const IPC_INVOKE_WRAPPER = /^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/

// A failed transcript save used to show the raw rejection: the channel name, then an fs errno, then the
// .tmp path of the atomic write. Nothing in that names a cause the user can clear, and main's 'Not signed
// in.' throw arrived wearing the identical wrapper, so a dropped session and a locked file read the same.
// Translate the causes we can actually diagnose into the one action that fixes each; keep the OS's own
// words (minus the plumbing) for everything else, because a vaguer line would be less true, not kinder.
// Every branch ends at the Save chip, which is genuinely armed in this state (Review.tsx's disabled rule).
export function saveFailureReason(err: unknown): string {
  const raw = (err instanceof Error ? err.message : String(err)).replace(IPC_INVOKE_WRAPPER, '')
  if (/not signed in/i.test(raw)) return "you're signed out. Sign in, then press Save."
  if (/\bENOSPC\b/.test(raw)) return 'the disk is full. Free up some space, then press Save.'
  if (/\bEPERM\b|\bEACCES\b/.test(raw))
    return "Métis isn't allowed to write to your meetings folder. Fix its permissions or choose another folder, then press Save."
  if (/\bEBUSY\b/.test(raw)) return 'another program is holding the file open. Close it, then press Save.'
  if (/\bENOENT\b/.test(raw)) return 'your meetings folder is missing. Choose a folder, then press Save.'
  return raw
}

/** The sentence main threw, without the channel wrapper. */
export function ipcErrorMessage(caught: unknown, fallback: string): string {
  return caught instanceof Error ? caught.message.replace(IPC_INVOKE_WRAPPER, '') : fallback
}
