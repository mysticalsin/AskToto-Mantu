/**
 * Canonical support and issue-report recipients shared across desktop, preload/renderer, and Operator.
 * Free of Node APIs so Worker and browser bundles can import it directly.
 */

export const DEFAULT_FEEDBACK_RECIPIENTS = ['twalteur@amaris.com', 'tberbessou@mantu.com'] as const

export const DEFAULT_FEEDBACK_EMAIL_CSV = 'twalteur@amaris.com,tberbessou@mantu.com'

const SAFE_EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/
const MAX_EMAIL_CHARS = 254

/**
 * Parse a comma- or semicolon-separated recipient list.
 * - `null`, `undefined`, or blank string returns the canonical default recipients.
 * - Non-empty input containing any line break, whitespace inside an address, HTML/header injection,
 *   or invalid email token returns `[]` (fail-closed).
 */
export function parseFeedbackRecipients(raw?: string | null): string[] {
  if (raw === null || raw === undefined) return [...DEFAULT_FEEDBACK_RECIPIENTS]
  if (typeof raw !== 'string') return []
  const trimmed = raw.trim()
  if (trimmed.length === 0) return [...DEFAULT_FEEDBACK_RECIPIENTS]
  if (/[\r\n]/.test(raw)) return []

  const parts = trimmed.split(/[,;]/)
  const out: string[] = []
  const seen = new Set<string>()

  for (const part of parts) {
    const candidate = part.trim()
    if (!candidate) return []
    if (candidate.length > MAX_EMAIL_CHARS || !SAFE_EMAIL_RE.test(candidate)) return []
    const key = candidate.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(candidate)
    }
  }

  return out
}
