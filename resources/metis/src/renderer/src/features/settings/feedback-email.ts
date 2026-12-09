import { DEFAULT_FEEDBACK_EMAIL_CSV, parseFeedbackRecipients } from '@shared/feedback-recipients'

declare const __METIS_FEEDBACK_EMAIL__: string

/** Blank defaults to canonical Mantu support recipients; malformed non-empty input yields no address. */
export function resolveFeedbackAddress(raw: unknown): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!trimmed) return DEFAULT_FEEDBACK_EMAIL_CSV
  if (typeof raw === 'string' && /[\r\n]/.test(raw)) return ''
  return parseFeedbackRecipients(trimmed).join(',')
}

export const METIS_FEEDBACK_EMAIL = resolveFeedbackAddress(
  typeof __METIS_FEEDBACK_EMAIL__ === 'string' ? __METIS_FEEDBACK_EMAIL__ : ''
)
