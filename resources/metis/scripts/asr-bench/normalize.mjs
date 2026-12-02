/**
 * Scoring text for the accuracy bench.
 * Case, punctuation, and number words are folded before WER and CER.
 * Accented letters stay, so a missing accent still counts as an error.
 */

const EN = {
  zero: 0,
  oh: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
  eleventh: 11,
  twelfth: 12,
  thirteenth: 13,
  fourteenth: 14,
  fifteenth: 15,
  twentieth: 20,
  thirtieth: 30
}

const FR = {
  zero: 0,
  un: 1,
  une: 1,
  deux: 2,
  trois: 3,
  quatre: 4,
  cinq: 5,
  six: 6,
  sept: 7,
  huit: 8,
  neuf: 9,
  dix: 10,
  onze: 11,
  douze: 12,
  treize: 13,
  quatorze: 14,
  quinze: 15,
  seize: 16,
  vingt: 20,
  trente: 30,
  quarante: 40,
  cinquante: 50,
  soixante: 60,
  cent: 100,
  mille: 1000,
  premier: 1,
  premiere: 1,
  deuxieme: 2,
  troisieme: 3,
  quatrieme: 4,
  cinquieme: 5
}

const FR_ALIAS = { vingts: 'vingt', cents: 'cent', milles: 'mille' }

function foldKey(token) {
  return token.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
}

const THOUSANDS_COMMA = /\d{1,3}(?:,\d{3})+(?!\d)/g
const THOUSANDS_SPACE = /\d{1,3}(?: \d{3})+(?!\d)/g

function prepare(text) {
  let s = String(text ?? '').toLowerCase().replace(/[’']/g, ' ')
  s = s.replace(/(\d+)(st|nd|rd|th)\b/g, '$1')
  // A group of exactly three digits is a thousands separator, not a decimal.
  s = s.replace(THOUSANDS_COMMA, (group) => group.replace(/,/g, ''))
  s = s.replace(THOUSANDS_SPACE, (group) => group.replace(/ /g, ''))
  s = s.replace(/(\d)[.,](\d)/g, '$1 decimalpoint $2')
  s = s.replace(/(\d+)h\b/g, '$1 heures')
  s = s.replace(/[^\p{L}\p{N}\s]/gu, ' ')
  return s.replace(/\s+/g, ' ').trim()
}

function isEnStart(token) {
  return Object.hasOwn(EN, token) || token === 'hundred' || token === 'thousand'
}

function parseEn(tokens, start) {
  let i = start
  if (!isEnStart(tokens[i])) return null
  let total = 0
  let current = 0
  let used = false
  let lastWasZero = false
  while (i < tokens.length) {
    const token = tokens[i]
    if (token === 'and') {
      const next = tokens[i + 1]
      if (!used || !(next && (Object.hasOwn(EN, next) || next === 'hundred'))) break
      i += 1
      continue
    }
    if (token === 'hundred') {
      current = (current || 1) * 100
      used = true
      lastWasZero = false
      i += 1
      continue
    }
    if (token === 'thousand') {
      total += (current || 1) * 1000
      current = 0
      used = true
      lastWasZero = false
      i += 1
      continue
    }
    if (!Object.hasOwn(EN, token)) break
    const value = EN[token]
    if (value >= 20 && current % 100 >= 20) break
    if (value >= 10 && value < 20 && current % 100 >= 10) break
    if (value < 10 && lastWasZero) break
    if (value < 10 && current % 10 !== 0) break
    lastWasZero = value === 0
    current += value
    used = true
    i += 1
  }
  if (!used) return null
  return { value: total + current, next: i }
}

function frToken(token) {
  const key = FR_ALIAS[foldKey(token)] || foldKey(token)
  return Object.hasOwn(FR, key) ? key : null
}

function parseFr(tokens, start) {
  let i = start
  if (!frToken(tokens[i])) return null
  let total = 0
  let current = 0
  let used = false
  let lastWasZero = false
  while (i < tokens.length) {
    const raw = tokens[i]
    if (raw === 'et') {
      const ones = frToken(tokens[i + 1])
      if (ones !== 'un') break
      current += 1
      used = true
      i += 2
      continue
    }
    if (frToken(raw) === 'quatre' && frToken(tokens[i + 1]) === 'vingt') {
      current += 80
      used = true
      i += 2
      continue
    }
    const key = frToken(raw)
    if (!key) break
    if (key === 'cent') {
      current = (current || 1) * 100
      used = true
      lastWasZero = false
      i += 1
      continue
    }
    if (key === 'mille') {
      total += (current || 1) * 1000
      current = 0
      used = true
      lastWasZero = false
      i += 1
      continue
    }
    const value = FR[key]
    if (value >= 20 && current % 100 >= 20) break
    if (value >= 10 && value < 20) {
      const mod = current % 100
      if (mod >= 10 && mod !== 60 && mod !== 80) break
    }
    if (value < 10 && lastWasZero) break
    if (value < 10 && current % 10 !== 0) break
    lastWasZero = value === 0
    current += value
    used = true
    i += 1
  }
  if (!used) return null
  return { value: total + current, next: i }
}

function foldNumbers(tokens) {
  const out = []
  let i = 0
  while (i < tokens.length) {
    const en = parseEn(tokens, i)
    const fr = parseFr(tokens, i)
    const hit = en && (!fr || en.next - i >= fr.next - i) ? en : fr
    if (!hit) {
      out.push(tokens[i])
      i += 1
      continue
    }
    out.push(String(hit.value))
    i = hit.next
  }
  const years = []
  for (let n = 0; n < out.length; n += 1) {
    const a = Number(out[n])
    const b = Number(out[n + 1])
    if ((a === 19 || a === 20) && Number.isInteger(b) && b >= 0 && b < 100 && String(out[n + 1]) === String(b)) {
      years.push(String(a * 100 + b))
      n += 1
      continue
    }
    years.push(out[n])
  }
  const digits = []
  let run = ''
  const flush = () => {
    if (run.length >= 2) digits.push(run)
    else if (run.length === 1) digits.push(run)
    run = ''
  }
  for (const token of years) {
    if (/^\d$/.test(token)) {
      run += token
      continue
    }
    flush()
    digits.push(token)
  }
  flush()
  const joined = []
  for (let n = 0; n < digits.length; n += 1) {
    if (digits[n + 1] === 'decimalpoint' && /^-?\d+$/.test(digits[n]) && /^-?\d+$/.test(digits[n + 2] || '')) {
      joined.push(`${digits[n]}.${digits[n + 2]}`)
      n += 2
      continue
    }
    if (digits[n] === 'point' || digits[n] === 'dot' || digits[n] === 'virgule') {
      const prev = joined[joined.length - 1]
      const next = digits[n + 1]
      if (prev && /^\d+$/.test(prev) && next && /^\d+$/.test(next)) {
        joined[joined.length - 1] = `${prev}.${next}`
        n += 1
        continue
      }
    }
    if (digits[n] !== 'decimalpoint') joined.push(digits[n])
  }
  return joined
}

/** Fold case, punctuation, and number words. Empty input becomes an empty string. */
export function normalizeTranscript(text) {
  const prepared = prepare(text)
  if (!prepared) return ''
  return foldNumbers(prepared.split(' ')).join(' ')
}

function editDistance(left, right) {
  const rows = left.length + 1
  const cols = right.length + 1
  const d = Array.from({ length: rows }, () => new Uint32Array(cols))
  for (let i = 0; i < rows; i += 1) d[i][0] = i
  for (let j = 0; j < cols; j += 1) d[0][j] = j
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
    }
  }
  return d
}

function rate(distance, refLength, hypLength) {
  if (refLength === 0) return hypLength === 0 ? 0 : 1
  return distance / refLength
}

/** Word error rate after normalization. */
export function wordErrorRate(reference, hypothesis) {
  const ref = normalizeTranscript(reference).split(' ').filter(Boolean)
  const hyp = normalizeTranscript(hypothesis).split(' ').filter(Boolean)
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1
  const table = editDistance(ref, hyp)
  return rate(table[ref.length][hyp.length], ref.length, hyp.length)
}

/** Character error rate after normalization. Spaces count as characters. */
export function characterErrorRate(reference, hypothesis) {
  const ref = [...normalizeTranscript(reference)]
  const hyp = [...normalizeTranscript(hypothesis)]
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1
  const table = editDistance(ref, hyp)
  return rate(table[ref.length][hyp.length], ref.length, hyp.length)
}

/** Word substitutions, most frequent first. Insertions and deletions are omitted. */
export function wordConfusions(reference, hypothesis, limit = 15) {
  const ref = normalizeTranscript(reference).split(' ').filter(Boolean)
  const hyp = normalizeTranscript(hypothesis).split(' ').filter(Boolean)
  const table = editDistance(ref, hyp)
  const pairs = new Map()
  let i = ref.length
  let j = hyp.length
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && ref[i - 1] === hyp[j - 1] && table[i][j] === table[i - 1][j - 1]) {
      i -= 1
      j -= 1
      continue
    }
    if (i > 0 && j > 0 && table[i][j] === table[i - 1][j - 1] + 1) {
      const key = `${ref[i - 1]}\u0000${hyp[j - 1]}`
      pairs.set(key, (pairs.get(key) || 0) + 1)
      i -= 1
      j -= 1
      continue
    }
    if (i > 0 && table[i][j] === table[i - 1][j] + 1) {
      i -= 1
      continue
    }
    j -= 1
  }
  return [...pairs.entries()]
    .map(([key, count]) => {
      const [from, to] = key.split('\u0000')
      return { reference: from, hypothesis: to, count }
    })
    .sort(
      (a, b) => b.count - a.count || a.reference.localeCompare(b.reference) || a.hypothesis.localeCompare(b.hypothesis)
    )
    .slice(0, limit)
}

/** Token counts behind a clip WER, so categories can sum errors instead of averaging rates. */
export function wordErrorCounts(reference, hypothesis) {
  const ref = normalizeTranscript(reference).split(' ').filter(Boolean)
  const hyp = normalizeTranscript(hypothesis).split(' ').filter(Boolean)
  const errors = ref.length === 0 ? (hyp.length === 0 ? 0 : 1) : editDistance(ref, hyp)[ref.length][hyp.length]
  return { errors, refWords: ref.length }
}
