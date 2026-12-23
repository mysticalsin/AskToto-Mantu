import { isAnonymousSpeakerName } from '@shared/speaker-screen-names'
import { BRAIN_EXTRACTION_PROMPT, MeetingExtractionSchema, type MeetingExtraction } from '@shared/brain'
import { INJECTION_GUARD } from '@shared/prompts'
import { alignQuote, extractNumerals, numeralDerivable, verifyNumericFact } from '@shared/grounding'
import { redactSecrets } from '@shared/redact'
import { stripContactPii } from '@shared/brain-contact-pii'
import { localSlotTokens } from '../llm/local'
import { correctedLater, settleLater } from './later-statements'
import { allAtOnce, inSteps, type Steps } from './in-steps'
import { EXTRACTION_REMINDER, fitWindowChars } from './local-extraction-fit'
import { commitmentKey, pushUnique, slugify } from './store'

export { recruitingRulesFor } from './retention-stage'

export const WINDOW_SIZE = 24_000
const WINDOW_OVERLAP = 1000

/** The largest window (chars) whose local extraction request fits a slot of `slotTokens`. */
export function localExtractionWindowChars(slotTokens: number, reserveChars = 0): number {
  return fitWindowChars(slotTokens, buildExtractionSystem(EXTRACTION_REMINDER).length + reserveChars, WINDOW_SIZE)
}

/** A meeting of about two hours in one request. Read in pieces, a fact corrected late stays stated as it was first said. */
const LARGE_WINDOW_SIZE = 120_000
/** Models known to hold that request. Anything absent (custom endpoints, Cloudflare, Groq, unnamed CLI defaults)
 *  keeps the small window: a window the model cannot hold leaves the meeting unindexed. */
const LARGE_CONTEXT_MODELS: Partial<Record<string, RegExp>> = {
  anthropic: /^claude-/,
  'claude-cli': /^(sonnet|opus|haiku|claude-)/,
  openai: /^(gpt-4o|gpt-4\.1|gpt-[56]|o[34])/,
  gemini: /^gemini-(1\.5|2|3)/,
  openrouter: /^(anthropic\/claude-|openai\/(gpt-4o|gpt-4\.1|gpt-[56])|google\/gemini-(2|3))/
}

/** The local route sizes windows to its current model slot; large-context cloud models read a whole meeting.
 *  The operator relay's request limit is not known to the app, so it keeps the small window. */
export function extractionWindowSize(
  first: { provider: string; model: string; operatorTransport?: unknown } | undefined,
  reserveChars = 0
): {
  size: number
  local: boolean
} {
  if (first?.provider !== 'local') {
    const large = !!first && !first.operatorTransport && !!LARGE_CONTEXT_MODELS[first.provider]?.test(first.model)
    return { size: large ? LARGE_WINDOW_SIZE : WINDOW_SIZE, local: false }
  }
  try {
    return { size: localExtractionWindowChars(localSlotTokens(first.model), reserveChars), local: true }
  } catch {
    return { size: WINDOW_SIZE, local: false }
  }
}

/** Apply optional secret redaction, then split the exact transcript text used for grounding. */
export function prepareMeetingWindows(redactSensitive: boolean, transcriptMd: string, size: number): string[] {
  const overlap = Math.min(WINDOW_OVERLAP, Math.floor(size / 8))
  // Contact PII (e-mail, phone, address, national ID, IBAN) is always stripped before the model sees the text (D2).
  const text = stripContactPii(redactSensitive ? redactSecrets(transcriptMd) : transcriptMd).text
  return splitIntoWindows(text, size, overlap)
}

/** Strip markdown fences / stray prose around the JSON object a model may still emit. */
export function extractJsonObject(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = fenced ? fenced[1] : raw
  const start = body.indexOf('{')
  if (start === -1) throw new Error('No JSON object in model output')

  // Small on-device models occasionally append a second JSON fragment or a prose note after the
  // requested object. Scan for the first balanced object, respecting braces and escapes in strings.
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < body.length; i++) {
    const ch = body[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return body.slice(start, i + 1)
    }
  }
  throw new Error('No complete JSON object in model output')
}

/** Lead with the injection guard, exactly like personas.ts's buildSystem does for other untrusted modes. */
export const buildExtractionSystem = (extra = ''): string =>
  INJECTION_GUARD.trimStart() + '\n\n' + BRAIN_EXTRACTION_PROMPT + extra

/** Split at transcript line boundaries with trailing context for facts crossing a window edge. */
export function splitIntoWindows(text: string, size = WINDOW_SIZE, overlap = WINDOW_OVERLAP): string[] {
  if (text.length <= size) return [text]
  const lines = text.split('\n')
  const windows: string[] = []
  let cur: string[] = []
  let curLen = 0
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const lineLen = line.length + 1
    if (curLen + lineLen > size && cur.length > 0) {
      windows.push(cur.join('\n'))
      const ov: string[] = []
      let ovLen = 0
      for (let j = cur.length - 1; j >= 0 && ovLen < overlap; j--) {
        ov.unshift(cur[j])
        ovLen += cur[j].length + 1
      }
      // MQA-017: i advances only after this line is accepted. If the overlap seed and this line do not
      // fit together, retrying the same state would emit the same window forever on the main process.
      // Drop overlap in that case; an oversized single line is safer than a synchronous infinite loop.
      if (ovLen + lineLen > size) {
        cur = []
        curLen = 0
      } else {
        cur = ov
        curLen = ovLen
      }
      continue
    }
    cur.push(line)
    curLen += lineLen
    i++
  }
  if (cur.length > 0) windows.push(cur.join('\n'))
  return windows
}

type Deal = NonNullable<MeetingExtraction['deal']>
type Account = NonNullable<MeetingExtraction['account']>

function pickAnchorWindow(windows: MeetingExtraction[]): number {
  const extractedIdx = windows.findIndex((w) => w.account?.confidence === 'EXTRACTED')
  if (extractedIdx !== -1) return extractedIdx
  const nonNullIdx = windows.findIndex((w) => w.account !== null)
  return nonNullIdx !== -1 ? nonNullIdx : 0
}

function combineDeal(windows: MeetingExtraction[]): Deal | null {
  const withDeal = windows.filter((w): w is MeetingExtraction & { deal: Deal } => w.deal !== null)
  if (withDeal.length === 0) return null
  const name = withDeal.find((w) => w.deal.name)?.deal.name ?? ''
  let stage = ''
  let win_likelihood_band: Deal['win_likelihood_band'] = null
  let band_evidence = ''
  let velocity: Deal['velocity'] = { signal: 'no-hard-date-found', evidence: '' }
  let amount: Deal['amount']
  let close_date: Deal['close_date']
  for (const w of withDeal) {
    if (w.deal.stage) stage = w.deal.stage
    if (w.deal.win_likelihood_band) {
      win_likelihood_band = w.deal.win_likelihood_band
      band_evidence = w.deal.band_evidence
    }
    if (w.deal.velocity.signal !== 'no-hard-date-found') velocity = w.deal.velocity
    if (w.deal.amount) amount = w.deal.amount
    if (w.deal.close_date) close_date = w.deal.close_date
  }
  return { name, stage, win_likelihood_band, band_evidence, velocity, amount, close_date }
}

/** Deterministically combine per-window results; single-window callers retain their original object. */
export function combineWindowExtractions(windows: MeetingExtraction[]): MeetingExtraction {
  if (windows.length <= 1) return windows[0]
  const anchor = windows[pickAnchorWindow(windows)]
  const people: MeetingExtraction['people'] = []
  for (const w of windows) for (const p of w.people) pushUnique(people, p, (x) => slugify(x.name))
  const commitments: MeetingExtraction['commitments'] = []
  for (const w of windows) {
    for (const c of w.commitments) {
      const at = commitments.findIndex((k) => commitmentKey(k.text) === commitmentKey(c.text))
      // Windows are in meeting order: a later timing for the same promise and owner is the correction.
      if (at < 0) commitments.push(c)
      else if (c.due_hint && commitments[at].by === c.by) commitments[at] = c
    }
  }
  const signals: MeetingExtraction['signals'] = []
  for (const w of windows) for (const sig of w.signals) pushUnique(signals, sig, (x) => `${x.kind}|${x.statement}`)
  const missed_signals: MeetingExtraction['missed_signals'] = []
  for (const w of windows) for (const m of w.missed_signals) pushUnique(missed_signals, m, (x) => x.statement)
  const feedback: MeetingExtraction['feedback'] = []
  for (const w of windows) for (const f of w.feedback) pushUnique(feedback, f, (x) => x.note)
  const numeric_facts: MeetingExtraction['numeric_facts'] = []
  for (const w of windows) {
    for (const n of w.numeric_facts)
      pushUnique(numeric_facts, n, (x) => `${x.kind}|${x.value}|${x.unit ?? ''}|${x.quote}`)
  }
  return {
    ...anchor,
    title24: anchor.title24,
    topics: anchor.topics,
    sentiment: anchor.sentiment,
    account: anchor.account as Account | null,
    people,
    deal: combineDeal(windows),
    signals,
    missed_signals,
    commitments,
    feedback,
    numeric_facts
  }
}

function stripLanguageMarkers(text: string): string {
  // These labels are renderer-added formatting, not speech. A quote must not ground against one; apply
  // this only to the verification reference, never to the text sent to the model. The fuzzy alignment
  // path can shift slightly around a removed marker, but exact-substring verification stays conservative.
  return text.replace(/^_?\[conversation switches to [^\]]+\]_?$/gm, '')
}

const HONORIFIC = /^(mr|mrs|ms|miss|dr|prof|m|mme|mlle)\.?$/
const nameParts = (name: string): string[] => name.trim().toLowerCase().split(/\s+/)

/** Two participants share a first name and a transcript label often carries only that. A full name the model
 *  chose for a promise is then a guess unless the quoted line says it, or only that one of the two is in the
 *  speaker labels: keep the first name alone otherwise. */
function withoutGuessedOwners(x: MeetingExtraction, transcript: string): MeetingExtraction['commitments'] {
  const fullNames = new Set(
    x.people
      .map((p) => nameParts(p.name))
      .filter((p) => p.length > 1)
      .map((p) => p.join(' '))
  )
  const firsts = [...fullNames].map((n) => n.split(' ')[0])
  const shared = new Set(firsts.filter((f, i) => firsts.indexOf(f) !== i && !HONORIFIC.test(f)))
  if (shared.size === 0) return x.commitments
  const lines = transcript.toLowerCase().split('\n')
  const labelled = new Set([...transcript.toLowerCase().matchAll(/\(([^()\n]+)\):\*\*/g)].map((m) => m[1]))
  return x.commitments.map((c) => {
    const parts = nameParts(c.by)
    if (parts.length < 2 || !shared.has(parts[0])) return c
    const present = [...fullNames].filter((n) => n.startsWith(parts[0] + ' ') && labelled.has(n))
    if (!labelled.has(parts[0]) && present.length === 1 && present[0] === parts.join(' ')) return c
    const quote = c.quote.toLowerCase()
    const said = (quote && lines.find((l) => l.includes(quote))) || quote
    return said.includes(parts.join(' ')) ? c : { ...c, by: c.by.trim().split(/\s+/)[0] }
  })
}

/** Verify numeric facts and commitment quotes against the exact prepared model input. */
export function verifyExtraction(x: MeetingExtraction, preparedText: string): MeetingExtraction {
  return allAtOnce(verifySteps(x, preparedText))
}

/** `verifyExtraction` in small pieces, for `inSteps`: a long meeting takes long enough to freeze the windows. */
export function* verifySteps(x: MeetingExtraction, preparedText: string): Steps<MeetingExtraction> {
  const grounding = stripLanguageMarkers(preparedText)
  // First, what a later statement replaced or took back; what is left is then checked against the transcript.
  const settled = yield* settleLater(x, grounding)
  const numeric_facts: MeetingExtraction['numeric_facts'] = []
  for (const f of settled.numeric_facts) {
    yield
    const outcome = verifyNumericFact({ value: f.value, quote: f.quote, unit: f.unit ?? undefined }, grounding)
    numeric_facts.push(outcome === 'verified' ? f : { ...f, confidence: 'AMBIGUOUS' as const })
  }
  const commitments: MeetingExtraction['commitments'] = []
  for (const c of withoutGuessedOwners(settled, grounding)) {
    yield
    commitments.push(!c.quote || alignQuote(c.quote, grounding) ? c : { ...c, confidence: 'AMBIGUOUS' as const })
  }
  return { ...settled, numeric_facts, commitments }
}

/** `verifyExtraction` with turns for the main process, which the windows need. */
export const verifyInTurns = (x: MeetingExtraction, preparedText: string): Promise<MeetingExtraction> =>
  inSteps(verifySteps(x, preparedText))

export function verifyDealAmount(amount: Deal['amount'], transcript: string): boolean {
  if (!amount || correctedLater(amount.value, amount.quote, stripLanguageMarkers(transcript))) return false
  return (
    verifyNumericFact(
      { value: amount.value, quote: amount.quote, unit: amount.currency },
      stripLanguageMarkers(transcript)
    ) === 'verified'
  )
}

export function verifyDealCloseDate(closeDate: Deal['close_date'], transcript: string): boolean {
  if (!closeDate || !closeDate.quote) return false
  if (!alignQuote(closeDate.quote, stripLanguageMarkers(transcript))) return false
  if (correctedLater(closeDate.value, closeDate.quote, stripLanguageMarkers(transcript))) return false
  const nums = extractNumerals(closeDate.value)
  if (nums.length === 0) return false
  return nums.every((n) => numeralDerivable(n.value, closeDate.quote))
}

export function verifyBandEvidence(bandEvidence: string, transcript: string): boolean {
  return !!bandEvidence && !!alignQuote(bandEvidence, stripLanguageMarkers(transcript))
}

/** The quote when the transcript contains it, else none. With no transcript to check (older callers) it stands. */
export function groundedQuote(quote: string, preparedText: string | undefined): string {
  return preparedText === undefined || verifyBandEvidence(quote, preparedText) ? quote : ''
}

/** Parse model output, discard malformed optional facts and exclude speaker-role pseudo-people. */
export function parseExtractionPayload(raw: string): MeetingExtraction {
  const payload: unknown = JSON.parse(extractJsonObject(raw))
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const extraction = payload as Record<string, unknown>
    if ('numeric_facts' in extraction) {
      const numericFacts = extraction.numeric_facts
      extraction.numeric_facts = Array.isArray(numericFacts)
        ? numericFacts.filter((fact) => {
            if (!fact || typeof fact !== 'object' || Array.isArray(fact)) return false
            const value = (fact as Record<string, unknown>).value
            return typeof value === 'number' && Number.isFinite(value)
          })
        : []
    }
  }
  const result = MeetingExtractionSchema.safeParse(payload)
  if (!result.success) {
    // MQA-114: exposing ZodError.message dumps its full serialized issue array into the user-facing
    // ingest failure. Keep the useful first path while leaving the model output available for retry.
    const issue = result.error.issues[0]
    const where = issue?.path?.length ? issue.path.join('.') : 'the response'
    throw new Error(`The model's summary did not match the expected meeting shape (at ${where}).`)
  }
  // MQA-116: role labels from the transcript are not participant identities; keeping them here creates
  // fake people in the graph. Their commitments are routed separately using the original `by` label.
  result.data.people = result.data.people.filter((p) => !isAnonymousSpeakerName(p.name))
  return result.data
}
