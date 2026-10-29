import { safeHref } from '@shared/safe-url'

export interface OpenExternalLinkDeps {
  openExternal(url: string): Promise<void>
  /** Tells the user the link did not open. Carries no URL. */
  notifyFailure(): void
}

const OPENABLE = /^(https:|mailto:)/i

/** Header fields a model-written mailto: link may not prefill (S-21): the message text and hidden recipients. */
const BLOCKED_MAILTO_FIELDS = new Set(['body', 'cc', 'bcc'])

/** A mailto: link keeps its recipient and subject; `body`, `cc` and `bcc` are removed. Other schemes pass through. */
export function stripMailtoPrefill(url: string): string {
  if (!/^mailto:/i.test(url)) return url
  const hash = url.indexOf('#')
  const bare = hash === -1 ? url : url.slice(0, hash)
  const q = bare.indexOf('?')
  if (q === -1) return bare
  const kept = bare
    .slice(q + 1)
    .split('&')
    .filter((pair) => {
      if (pair === '') return false
      let key = pair.split('=')[0] ?? ''
      try {
        key = decodeURIComponent(key)
      } catch {
        return false
      }
      return !BLOCKED_MAILTO_FIELDS.has(key.trim().toLowerCase())
    })
  return kept.length > 0 ? `${bare.slice(0, q)}?${kept.join('&')}` : bare.slice(0, q)
}

/**
 * The one safe path for a model- or user-content link to leave the app (G55): scheme allow-list (https and mailto
 * only; javascript:, file:, data:, custom schemes and plain http never reach the OS), and a failed open is reported to
 * the user instead of being a dropped promise. Resolves true only when the OS accepted the link.
 */
export async function openExternalLink(url: string, deps: OpenExternalLinkDeps): Promise<boolean> {
  const safe = safeHref(url)
  const ok = safe !== null && OPENABLE.test(safe)
  if (ok) {
    try {
      await deps.openExternal(stripMailtoPrefill(safe))
      return true
    } catch {
      /* falls through to the one visible failure */
    }
  }
  try {
    deps.notifyFailure()
  } catch {
    /* the window may already be gone */
  }
  return false
}
