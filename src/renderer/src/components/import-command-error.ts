/** Carries a quick command's import failure to History, which shows import errors, whether or not it is open yet. */
let pending: string | null = null
let show: ((message: string) => void) | null = null

export function reportImportCommandError(message: string): void {
  if (show) show(message)
  else pending = message
}

export function onImportCommandError(listener: (message: string) => void): () => void {
  show = listener
  if (pending) listener(pending)
  pending = null
  return () => {
    if (show === listener) show = null
  }
}
