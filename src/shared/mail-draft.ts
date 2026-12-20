/**
 * What `mail:openDraft` reports, shared by main, preload and the renderer. The text is never cut:
 * `via` says which door took it, `opened` is false when no mail app answered, and `copied` is true only when
 * the full text really reached the clipboard (a paste prompt opened, or no mail app opened).
 */
export interface MailDraftResult {
  via: 'outlook' | 'mail'
  opened: boolean
  copied: boolean
}
