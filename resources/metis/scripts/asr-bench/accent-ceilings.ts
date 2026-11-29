/** M192 accent results. A later bench fails above the recorded WER by the stated margin. */

export const ACCENT_ERROR_MARGIN = 2

export const ACCENT_RECORDED = {
  'fr-ca-fast': { errors: 9, wer: 0.145 },
  'en-in-clean': { errors: 6, wer: 0.1 }
} as const

export interface AccentVerdict {
  verdict: 'pass' | 'fail'
  reason: string
}

export function judgeAccent(id: string, errors: number, refWords: number): AccentVerdict {
  const recorded = ACCENT_RECORDED[id as keyof typeof ACCENT_RECORDED]
  if (!recorded) return { verdict: 'fail', reason: 'unknown clip' }
  if (!Number.isInteger(errors) || errors < 0) return { verdict: 'fail', reason: 'errors unread' }
  if (!Number.isFinite(refWords) || refWords <= 0) return { verdict: 'fail', reason: 'reference unread' }
  const errorLimit = recorded.errors + ACCENT_ERROR_MARGIN
  const werLimit = recorded.wer * 1.25
  const wer = errors / refWords
  if (errors > errorLimit) {
    return { verdict: 'fail', reason: `${id} errors ${errors} above ${errorLimit}` }
  }
  if (wer > werLimit + 1e-9) {
    return { verdict: 'fail', reason: `${id} WER ${wer} above ${werLimit}` }
  }
  return { verdict: 'pass', reason: `${id} within the M192 margin` }
}
