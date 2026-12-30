import type { PublicSettings } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'

const CUSTOM_ENDPOINT_PLACEHOLDER = 'https://your-endpoint/v1'

/** The own endpoint's address as far as the person has given one: '' for none, not https, or the placeholder. */
export function endpointAddress(url: string): string {
  return /^https:\/\//i.test(url) && url !== CUSTOM_ENDPOINT_PLACEHOLDER ? url : ''
}

/** The last four characters of a saved key, or dots alone. */
export function shownTail(tail: string | undefined): string {
  if (!tail || !/^[A-Za-z0-9_-]{4}$/.test(tail)) return '••••'
  return `•••• ${tail}`
}

/** Custom is rejected unless customBaseUrl is already https. Seed the placeholder in that case only. */
export function activationPatch(provider: ProviderId, customBaseUrl: string): Partial<PublicSettings> {
  if (provider === 'custom' && !/^https:\/\//i.test(customBaseUrl)) {
    return { provider, customBaseUrl: CUSTOM_ENDPOINT_PLACEHOLDER }
  }
  return { provider }
}

/** A pasted key without the quotes, the 'Bearer ' prefix or the line breaks that often come with it. */

const OUTER_QUOTE_PAIRS: readonly [string, string][] = [
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
  ['\u201C', '\u201D'],
  ['\u2018', '\u2019'],
  ['\u00AB', '\u00BB']
]

function stripOuterQuotes(value: string): string {
  for (const [open, close] of OUTER_QUOTE_PAIRS) {
    if (value.length >= 2 && value.startsWith(open) && value.endsWith(close)) {
      return value.slice(open.length, -close.length).trim()
    }
  }
  return value
}

export function cleanKeyInput(raw: string): string {
  let text = raw.replace(/[\r\n\u200B-\u200D\uFEFF]/g, '').trim()
  for (let i = 0; i < 3; i++) {
    const before = text
    text = stripOuterQuotes(text)
    if (/^bearer\s+/i.test(text)) {
      text = text.replace(/^bearer\s+/i, '').trim()
    }
    text = stripOuterQuotes(text)
    if (text === before) break
  }
  return text
}
