/** The slice of an Electron IPC event the helper-sender check reads. */
export interface HelperIpcEvent {
  sender: { getURL(): string }
  senderFrame?: { parent: unknown | null; url: string } | null
}

/**
 * True only for the guided grant helper's own top frame (S-10): the sender is the helper's WebContents, the frame is
 * the top frame (not a subframe), and its URL is still the page that WebContents is showing. Same constraint as the
 * main-window assertion, so a stale or embedded frame cannot drive the helper channels.
 */
export function isHelperTopFrame(event: HelperIpcEvent, helperContents: { getURL(): string } | null): boolean {
  if (helperContents === null || event.sender !== helperContents) return false
  const frame = event.senderFrame
  return !!frame && frame.parent === null && frame.url === helperContents.getURL()
}
