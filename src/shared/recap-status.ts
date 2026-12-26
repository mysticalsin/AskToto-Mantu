/** Explicit generation outcome. Missing means legacy/unspecified, never verified completion. */
export const RECAP_STATUSES = ['complete', 'incomplete', 'no_consent', 'too_short', 'failed', 'processing'] as const
export type RecapStatus = (typeof RECAP_STATUSES)[number]

/** One length limit for a saved summary: more than the model's output ceiling can produce. Storage, IPC and the
 *  editor share it, so nothing is shown that cannot be saved. */
export const RECAP_MAX_CHARS = 100_000

const RECAP_STATUS_SET: ReadonlySet<string> = new Set(RECAP_STATUSES)

export function readRecapStatus(value: unknown): RecapStatus | undefined {
  return typeof value === 'string' && RECAP_STATUS_SET.has(value) ? (value as RecapStatus) : undefined
}

/** Short muted status label for History rows when a meeting did not produce a normal summary (MET-026). */
export function meetingStatusBadgeLabel(status: RecapStatus | undefined, locale = ''): string | null {
  const isFr = /^fr\b/i.test(locale.trim())
  switch (status) {
    case 'no_consent':
      return isFr ? "Non enregistré · Un participant n'a pas consenti" : 'Not recorded · A participant did not consent'
    case 'too_short':
      return isFr ? 'Trop court pour résumer' : 'Too short to summarize'
    case 'failed':
      return isFr ? 'Échec du résumé' : 'Summary failed'
    case 'processing':
      return isFr ? 'Génération du résumé…' : 'Generating summary…'
    default:
      return null
  }
}

/** Shared by IPC and direct storage callers; never serialize arbitrary provider error text. */
export function recapStatusValidationError(text: string, status: unknown): string | null {
  if (status === undefined) return null
  if (!readRecapStatus(status)) return 'Invalid summary completion status.'
  if (status === 'complete' && !text.trim()) return 'A complete summary must contain text.'
  if (/^## Full transcript/m.test(text.trim()))
    return 'The "## Full transcript" heading is reserved. Please rename it in your notes.'
  return null
}
