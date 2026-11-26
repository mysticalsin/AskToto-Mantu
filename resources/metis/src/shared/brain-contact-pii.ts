/**
 * Deterministic contact-PII stripping for the brain (D2): e-mails, phone numbers, street addresses, national IDs
 * and IBANs, for EU, UK, US, CA and BR formats. Runs before extraction (so the model never sees them) and again on
 * every stored string. Deliberately shape-based and conservative about plain digit runs, so amounts, dates and
 * times in a business transcript are left alone. Secrets (cards, keys, SSNs) stay with `redactSecrets`.
 */

export type ContactPiiKind = 'email' | 'phone' | 'address' | 'national_id' | 'iban'
export type ContactPiiCounts = Record<ContactPiiKind, number>

export const emptyPiiCounts = (): ContactPiiCounts => ({ email: 0, phone: 0, address: 0, national_id: 0, iban: 0 })

const MARK: Record<ContactPiiKind, string> = {
  email: '[redacted email]',
  phone: '[redacted phone]',
  address: '[redacted address]',
  national_id: '[redacted id]',
  iban: '[redacted iban]'
}

function ibanValid(raw: string): boolean {
  const s = raw.replace(/\s+/g, '').toUpperCase()
  if (s.length < 15 || s.length > 34) return false
  const moved = s.slice(4) + s.slice(0, 4)
  let rem = 0
  for (const ch of moved) {
    const v = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch
    for (const d of v) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97
  }
  return rem === 1
}

function cpfValid(raw: string): boolean {
  const d = raw.replace(/\D/g, '')
  if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false
  const calc = (len: number): number => {
    let sum = 0
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i)
    const r = (sum * 10) % 11
    return r === 10 ? 0 : r
  }
  return calc(9) === Number(d[9]) && calc(10) === Number(d[10])
}

interface Rule {
  kind: ContactPiiKind
  re: RegExp
  ok?: (match: string) => boolean
}

const STREET_EN =
  '(?:Street|St|Road|Rd|Avenue|Ave|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Close|Terrace|Place|Crescent)'
const RULES: Rule[] = [
  { kind: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g },
  { kind: 'iban', re: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g, ok: ibanValid },
  // National IDs. UK NINO, FR INSEE (15 digits), BR CPF (validated), CA SIN only behind its label.
  { kind: 'national_id', re: /\b[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z] ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b/g },
  { kind: 'national_id', re: /\b[12] ?\d{2} ?(?:0[1-9]|1[0-2]) ?(?:\d{2}|2[AB]) ?\d{3} ?\d{3}(?: ?\d{2})?\b/g },
  { kind: 'national_id', re: /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, ok: cpfValid },
  {
    kind: 'national_id',
    re: /\b(?:SIN|social insurance number|NIF|NIR|num[eé]ro de s[eé]curit[eé] sociale|CPF|passport|passeport|passaporte|RG)\b[^\n\d]{0,20}\d[\d .-]{5,14}\d/gi
  },
  // Street addresses: "12 Baker Street", "12 rue de la Paix", "Rua das Flores, 120".
  {
    kind: 'address',
    re: new RegExp(`\\b\\d{1,5}[A-Za-z]?,?\\s+(?:[A-Z][\\w'.-]*\\s+){1,4}${STREET_EN}\\b\\.?`, 'g')
  },
  {
    kind: 'address',
    re: /\b\d{1,4}(?:\s?(?:bis|ter))?,?\s+(?:rue|avenue|av\.|boulevard|bd|chemin|impasse|all[eé]e|quai|place|route|cours)\s+[\p{L}'’. -]{2,40}(?:,?\s*\d{5}\b(?:\s+[\p{Lu}][\p{L}-]+)?)?/giu
  },
  {
    kind: 'address',
    re: /\b(?:Rua|Avenida|Av\.|Travessa|Alameda|Pra[cç]a|Estrada|Largo)\s+[\p{L}'’. -]{2,40},?\s*(?:n[ºo°.]?\s*)?\d{1,5}\b(?:\s*[-,]\s*[\p{L}. ]{2,30})?/giu
  },
  { kind: 'address', re: /\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}\b/g }, // UK postcode
  { kind: 'address', re: /\b[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z] ?\d[ABCEGHJ-NPRSTV-Z]\d\b/g }, // CA postcode
  { kind: 'address', re: /\b\d{5}-\d{3}\b/g }, // BR CEP
  // Phones: international, FR national, UK national, NANP, BR with area code, or behind a "tel" label.
  { kind: 'phone', re: /(?<![\w/])\+\d{1,3}[ .-]?\(?\d{1,4}\)?(?:[ .-]?\d{2,4}){2,4}(?!\d)/g },
  { kind: 'phone', re: /(?<![\w/+])0[1-9](?:[ .-]?\d{2}){4}(?!\d)/g },
  { kind: 'phone', re: /(?<![\w/+])0\d{3,4} ?\d{3} ?\d{3,4}(?!\d)/g },
  { kind: 'phone', re: /(?<![\w/+])(?:\(\d{3}\) ?\d{3}[ .-]\d{4}|\d{3}[.-]\d{3}[.-]\d{4})(?!\d)/g },
  { kind: 'phone', re: /(?<![\w/+])\(\d{2}\) ?9?\d{4}[ -]?\d{4}(?!\d)/g },
  {
    kind: 'phone',
    re: /\b(?:tel|t[eé]l[eé]phone|phone|mobile|cell|celular|whats-?app|portable|fax)\b[^\n\d]{0,12}\d[\d .()-]{6,16}\d/gi
  }
]

/** Strip contact PII from `text`, returning the cleaned text and per-kind counts (never the values). */
export function stripContactPii(text: string): { text: string; counts: ContactPiiCounts } {
  const counts = emptyPiiCounts()
  let out = text
  for (const rule of RULES) {
    out = out.replace(rule.re, (m) => {
      if (rule.ok && !rule.ok(m)) return m
      counts[rule.kind] += 1
      return MARK[rule.kind]
    })
  }
  return { text: out, counts }
}

export const totalPii = (c: ContactPiiCounts): number => c.email + c.phone + c.address + c.national_id + c.iban
