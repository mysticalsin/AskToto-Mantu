/**
 * Local-first secret redaction (product brief section I). Strips HIGH-CONFIDENCE secrets from text before
 * it leaves the device for a cloud model — credit-card numbers (Luhn-validated), SSNs, private-key blocks,
 * and recognised API-key/token formats. Deliberately conservative: it does NOT touch phone numbers, emails,
 * or ordinary digits, because those are routinely discussed in meetings and redacting them would gut the
 * copilot's usefulness. The bias is "only redact what is almost certainly a secret."
 * Authorization Bearer/Basic values, Cookie and Set-Cookie values, and user:password in a URL are
 * secrets (the URL host stays). Emails stay visible.
 *
 * Applied to the AUTO-CAPTURED transcript on the cloud-send path only — never the user's own typed question
 * (that's deliberate) and never the locally-saved meeting file (that keeps the verbatim original).
 *
 * Pure so it lives in shared/ and is fully unit-tested. The provider-key half is DERIVED from
 * providers.ts's own `keyPattern` prefixes rather than hand-listed: three formats this app itself accepts
 * (nvapi- for NVIDIA NIM — the default provider — plus gsk_ for Groq and xai- for Grok) had no rule here,
 * so those keys passed through unredacted. Deriving them closes the class instead of the instances: a
 * provider added later with a new prefix is covered the moment it is declared, and redact.test.ts asserts
 * that every declared prefix really is redacted.
 */

import { PROVIDERS } from './providers'

/**
 * One redaction rule per provider prefix this app can auto-detect. `keyPattern` is a RegExp source
 * anchored at the start ('^nvapi-'); the anchor is dropped and a body requirement added, so the rule
 * matches a real key sitting inside a sentence rather than a bare mention of the prefix. Providers whose
 * keys are not reliably prefixed declare '' and contribute nothing — the generic rules below still cover
 * the common shapes (sk-, JWT, Bearer).
 */
const PROVIDER_KEY_PATTERNS: RegExp[] = Array.from(
  new Set(
    Object.values(PROVIDERS)
      .map((p) => p.keyPattern)
      .filter((src) => src.startsWith('^') && src.length > 1)
      .map((src) => src.slice(1))
  )
).map((prefix) => new RegExp(`${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[A-Za-z0-9._-]{16,}`, 'g'))

/** Luhn check — the checksum every real credit-card number satisfies. Filters out random digit runs. */
function luhnValid(digits: string): boolean {
  let sum = 0
  let alt = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48
    if (n < 0 || n > 9) return false
    if (alt) {
      n *= 2
      if (n > 9) n -= 9
    }
    sum += n
    alt = !alt
  }
  return sum % 10 === 0
}

/** Match real payment-card IIN/BIN prefixes and lengths so 13-digit Unix ms timestamps (1...) are never redacted. */
function looksLikePaymentCard(digits: string): boolean {
  const len = digits.length
  if (len < 13 || len > 19) return false
  if (digits.startsWith('4')) return len === 13 || len === 16 || len === 19 // Visa
  if (/^5[1-5]/.test(digits) || /^(?:222[1-9]|22[3-9]\d|2[3-6]\d{2}|27[01]\d|2720)/.test(digits)) return len === 16 // Mastercard
  if (/^3[47]/.test(digits)) return len === 15 // Amex
  if (/^(?:6011|65|64[4-9])/.test(digits)) return len >= 16 && len <= 19 // Discover
  if (/^(?:30[0-5]|36|3[89])/.test(digits)) return len >= 14 && len <= 19 // Diners
  if (/^35(?:2[89]|[3-8]\d)/.test(digits)) return len >= 16 && len <= 19 // JCB
  if (digits.startsWith('62')) return len >= 16 && len <= 19 // UnionPay
  if (/^(?:50|5[6-9]|6\d)/.test(digits)) return len >= 13 && len <= 19 // Maestro / RuPay
  return false
}

// Quoted values may contain spaces. A backslash escapes the next character. An already-redacted
// value stays, so the key remains visible in the log line.
function readTokenValue(text: string, i: number): { value: string; end: number } | null {
  if (i >= text.length) return null
  const quote = text[i]
  if (quote === '"' || quote === "'") {
    let j = i + 1
    while (j < text.length) {
      if (text[j] === '\\') {
        j += 2
        continue
      }
      if (text[j] === quote) return { value: text.slice(i + 1, j), end: j + 1 }
      j += 1
    }
    let k = i + 1
    while (k < text.length && !/\s/.test(text[k])) k += 1
    return { value: text.slice(i + 1, k), end: k }
  }
  let k = i
  while (k < text.length && !/\s/.test(text[k]) && text[k] !== '"' && text[k] !== "'") k += 1
  if (k === i) return null
  return { value: text.slice(i, k), end: k }
}

// `[redacted]}` is the marker plus JSON punctuation, not a new secret.
function isRedactedMarker(value: string): boolean {
  return value === '[redacted]' || /^\[redacted\][}\],);.]+$/.test(value)
}

function redactGitlabTokenKeys(text: string): string {
  const re = /(["']?)(\bprivate[-_]token\b)\1(\s*[:=]\s*)/gi
  let out = ''
  let from = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    const at = match.index + match[0].length
    const read = readTokenValue(text, at)
    if (!read) {
      re.lastIndex = at + 1
      continue
    }
    re.lastIndex = read.end
    if (read.value === '' || isRedactedMarker(read.value)) continue
    const quote = match[1] ?? ''
    const name = match[2] ?? ''
    const sep = match[3] ?? ''
    const label = name.includes('_') ? name : 'PRIVATE-TOKEN'
    out += text.slice(from, match.index) + `${quote}${label}${quote}${sep}[redacted]`
    from = read.end
  }
  return out + text.slice(from)
}

// https://user:pass@host keeps the host. A port (host:8080) has no "@", so it stays.
function redactUrlCredentials(text: string): string {
  return text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]*:[^/\s@]+@/gi, (_m, scheme: string) => {
    return `${scheme}[redacted]@`
  })
}

function labeledRedaction(match: RegExpExecArray): string {
  const quote = match[1] ?? ''
  const label = match[2] ?? ''
  const sep = match[3] ?? ''
  return `${quote}${label}${quote}${sep}[redacted]`
}

const COOKIE_BODY = /^[^\s=;,]+=[^\s;,]{4,}(?:\s*;\s*[^\s=;,]+=[^\s;,]*)*/
const COOKIE_SECRET = /[^\s=;,]+=[^\s;,]{4,}/
const AUTH_VALUE = /^(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/i

function cookieSecret(value: string): boolean {
  return value !== '' && !isRedactedMarker(value) && COOKIE_SECRET.test(value)
}

function authSecret(value: string): boolean {
  return value !== '' && !isRedactedMarker(value) && AUTH_VALUE.test(value)
}

// Quoted values are taken whole (so a space inside the quotes cannot leak). Unquoted values stay
// the same shape as before: a cookie stops before a flag such as HttpOnly, and a bearer stops at
// the token. A label with no secret, including ordinary prose, is left alone.
function scanLabeled(text: string, key: RegExp, secret: (value: string) => boolean, bare: RegExp): string {
  const re = new RegExp(key.source, 'gi')
  let out = ''
  let from = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    const at = match.index + match[0].length
    const quoted = text[at] === '"' || text[at] === "'"
    let end = at + 1
    let hide = false
    if (quoted) {
      const read = readTokenValue(text, at)
      if (read) {
        end = Math.max(read.end, at + 1)
        hide = secret(read.value)
      }
    } else {
      const body = bare.exec(text.slice(at))
      if (body) {
        end = at + body[0].length
        hide = true
      }
    }
    re.lastIndex = end
    if (!hide) continue
    out += text.slice(from, match.index) + labeledRedaction(match)
    from = end
  }
  return out + text.slice(from)
}

// A real cookie header has name=value. Prose such as "Cookie recipe: flour" has no equals.
function redactCookieValues(text: string): string {
  return scanLabeled(text, /(["']?)(\b(?:set-cookie|cookie)\b)\1(\s*[:=]\s*)/gi, cookieSecret, COOKIE_BODY)
}

// Runs after the long Bearer key rule, so a 20+ char bearer stays "[redacted key]".
// Shorter Bearer and Basic values are masked here. "Bearer of ..." is too short to match.
function redactAuthorizationValues(text: string): string {
  return scanLabeled(text, /(["']?)(\bauthorization\b)\1(\s*[:=]\s*)/gi, authSecret, AUTH_VALUE)
}

export function redactSecrets(input: string): string {
  if (!input) return input
  let text = input

  // 1. PEM private-key blocks (multi-line) — redact the whole block.
  text = text.replace(
    /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
    '[redacted private key]'
  )

  // GitLab sends PRIVATE-TOKEN. A value that is not glpat-shaped still must not reach a log line.
  // Run before the token patterns so a glpat value is removed whole, not split around "[redacted key]".
  text = redactUrlCredentials(text)
  text = redactGitlabTokenKeys(text)
  text = redactCookieValues(text)

  // 2. Recognised API-key / token formats (provider-specific prefixes are near-zero false-positive).
  const keyPatterns: RegExp[] = [
    /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g, // Anthropic
    // '-' has to stay in this class. Without it the run stops at the prefix's own dash and never reaches
    // 20 chars, so every dashed-prefix key walks straight through — including the sk-kimi- key this app
    // supports as a provider (providers.ts) and OpenAI's current sk-proj- project keys.
    /\bsk-[A-Za-z0-9_-]{20,}\b/g, // OpenAI + generic sk- keys, flat or dash-prefixed
    /\bgh[posru]_[A-Za-z0-9]{20,}\b/g, // GitHub tokens (ghp_/gho_/ghs_/ghr_/ghu_)
    /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, // GitHub fine-grained PAT
    /\bglpat-[A-Za-z0-9_-]{20,}\b/g, // GitLab personal access tokens
    /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, // Slack tokens
    /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
    /\bAIza[0-9A-Za-z_-]{35}\b/g, // Google API key
    /\bBearer\s+[A-Za-z0-9._-]{20,}\b/g, // Authorization: Bearer <token>
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g // bare JWT (header.payload.sig — eyJ prefix is base64url of '{"')
  ]
  // Provider-declared prefixes first (nvapi-, gsk_, xai-, sk-ant-, sk-or-, sk-kimi-, AIza, eyJ …), then
  // the generic shapes above. Order does not matter — every rule replaces with the same marker — but the
  // derived set is what guarantees a newly added provider is never silently uncovered.
  for (const re of [...PROVIDER_KEY_PATTERNS, ...keyPatterns]) text = text.replace(re, '[redacted key]')
  text = redactAuthorizationValues(text)

  // 3. Generic "secret: <value>" assignments — only when a secret-ish label precedes the value, so we don't
  // nuke ordinary numbers/words. Keeps the label, redacts the value.
  text = text.replace(
    /\b(api[_-]?key|secret|access[_-]?token|auth[_-]?token|password|passwd|client[_-]?secret)["']?(\s*[:=]\s*)(["']?)([^\s"']{6,})\3/gi,
    (_m, label, sep) => `${label}${sep}[redacted]`
  )

  // 4. US SSN (xxx-xx-xxxx) — distinct from phone numbers (xxx-xxx-xxxx), so no phone collisions.
  text = text.replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[redacted SSN]')

  // 5. Credit-card numbers: 13-19 digit runs (optionally grouped by spaces/dashes) that match a real
  // payment-card IIN/length and pass Luhn. Gating on IIN prevents 13-digit Unix ms timestamps (1...)
  // and ordinary numeric IDs from being mangled into [redacted card].
  text = text.replace(/\b\d(?:[ -]?\d){12,18}\b/g, (m) => {
    const digits = m.replace(/[ -]/g, '')
    if (!looksLikePaymentCard(digits)) return m
    return luhnValid(digits) ? '[redacted card]' : m
  })

  return text
}
